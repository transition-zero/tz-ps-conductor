import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { ChartWindow } from "@/components/chart/types";

export type Resolution = "as-modelled" | "daily" | "weekly" | "monthly";

export const RESOLUTIONS: readonly Resolution[] = [
	"as-modelled",
	"daily",
	"weekly",
	"monthly",
];

export const RESOLUTION_NAMES = {
	"as-modelled": msg`As modelled`,
	daily: msg`Daily`,
	weekly: msg`Weekly`,
	monthly: msg`Monthly`,
} as const;

export const DAY = 86_400_000;
const LABEL =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?(?:Z|([+-])(\d{2}):?(\d{2}))?$/;

export type Snapshots = readonly { index: number; label: string }[];

/** The fewest snapshots a set window holds. */
export const MIN_ZOOM = 6;

/**
 * Reads a snapshot label's date and time as UTC, whatever offset it carries, so a
 * clock change cannot make a 23-hour day. Undefined when the label is not a date.
 */
export function parseLabel(label: string): number | undefined {
	const match = LABEL.exec(label);
	if (!match) return undefined;
	const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
		.slice(1, 7)
		.map((part) => Number(part ?? 0));
	if (hour > 23 || minute > 59 || second > 59) return undefined;
	// Not Date.UTC, which reads a year from 0 to 99 as 1900 to 1999.
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
		return undefined;
	date.setUTCHours(
		hour,
		minute,
		second,
		Number((match[7] ?? "0").padEnd(3, "0")),
	);
	return date.getTime();
}

/** The real instant of a label: its wall-clock time less any offset it carries. */
export function instantOf(label: string, wall: number): number {
	const [, sign, hours, minutes] = LABEL.exec(label)?.slice(7) ?? [];
	if (!sign) return wall;
	const offset = (Number(hours) * 60 + Number(minutes)) * 60_000;
	return sign === "+" ? wall - offset : wall + offset;
}

// A network's labels are one array for as long as its query holds them, and a year of
// hours takes tens of milliseconds to read: each array is read once.
const parsed = new WeakMap<readonly string[], readonly number[] | undefined>();

/**
 * Every label's wall-clock time, or undefined unless every label is a date and none
 * is earlier in real time than the one before. An unzoned label at a clock change can
 * repeat an hour; a zoned one runs on in real time while its wall clock goes back.
 */
export function parseLabels(
	labels: readonly string[],
): readonly number[] | undefined {
	if (parsed.has(labels)) return parsed.get(labels);
	const times = readLabels(labels);
	parsed.set(labels, times);
	return times;
}

function readLabels(labels: readonly string[]): number[] | undefined {
	const times: number[] = [];
	let previous = Number.NEGATIVE_INFINITY;
	for (const label of labels) {
		const time = parseLabel(label);
		if (time === undefined) return undefined;
		const instant = instantOf(label, time);
		if (instant < previous) return undefined;
		previous = instant;
		times.push(time);
	}
	return times;
}

function windowOf(count: number, timeWindow: ChartWindow | null) {
	return timeWindow ?? { offset: 0, length: count };
}

function keyOf(
	resolution: Exclude<Resolution, "as-modelled">,
	time: number,
	firstDay: number,
) {
	const day = Math.floor(time / DAY);
	if (resolution === "daily") return day;
	if (resolution === "weekly") return Math.floor((day - firstDay) / 7);
	const date = new Date(time);
	return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/**
 * The first snapshot of each bucket inside the window, as indexes into the whole
 * period, not into the window. Weeks run seven days from the period's first day.
 * Undefined for As modelled, or when the labels are not dates.
 */
export function bucketStarts(
	labels: readonly string[],
	timeWindow: ChartWindow | null,
	resolution: Resolution,
): number[] | undefined {
	if (resolution === "as-modelled") return undefined;
	return bucketStartsOf(parseLabels(labels), timeWindow, resolution);
}

/** `bucketStarts` over labels already read by `parseLabels`, for a caller that buckets one axis often. */
export function bucketStartsOf(
	times: readonly number[] | undefined,
	timeWindow: ChartWindow | null,
	resolution: Resolution,
): number[] | undefined {
	if (resolution === "as-modelled" || !times?.length) return undefined;
	const firstDay = Math.floor((times[0] ?? 0) / DAY);
	const { offset, length } = windowOf(times.length, timeWindow);
	const starts: number[] = [];
	let previous: number | undefined;
	const stop = Math.min(offset + length, times.length);
	for (let index = offset; index < stop; index++) {
		const key = keyOf(resolution, times[index] ?? 0, firstDay);
		if (key !== previous) starts.push(index);
		previous = key;
	}
	return starts;
}

/** The resolutions the window's span allows: none but As modelled for labels that are not dates. */
export function resolutionsFor(
	labels: readonly string[],
	timeWindow: ChartWindow | null,
): Resolution[] {
	const times = parseLabels(labels);
	if (!times || times.length < 2) return ["as-modelled"];
	const step = (times[1] ?? 0) - (times[0] ?? 0);
	const { offset, length } = windowOf(labels.length, timeWindow);
	const span = (times[offset + length - 1] ?? 0) - (times[offset] ?? 0) + step;
	return RESOLUTIONS.filter(
		(resolution) =>
			resolution === "as-modelled" ||
			(resolution === "daily" && step < DAY && span > DAY) ||
			(resolution === "weekly" && step < 7 * DAY && span > 7 * DAY) ||
			(resolution === "monthly" && step < 28 * DAY && span > 31 * DAY),
	);
}

/**
 * The first week, for a period of snapshots less than a day apart that runs longer than
 * one: a year of hours opens on 168 of them. Null, for the whole period, otherwise.
 */
export function openingWindow(labels: readonly string[]): ChartWindow | null {
	const times = parseLabels(labels);
	const first = times?.[0];
	if (first === undefined || (times?.[1] ?? first) - first >= DAY) return null;
	const length = times?.findIndex((time) => time >= first + 7 * DAY) ?? -1;
	return length >= MIN_ZOOM ? { offset: 0, length } : null;
}

/**
 * The resolution asked for, or the next coarser one whose bucket count fits `points`
 * where it does not, else the coarsest.
 */
export function fittingResolution(
	labels: readonly string[],
	timeWindow: ChartWindow | null,
	resolution: Resolution,
	points: number,
): Resolution {
	return fittingResolutionOf(
		parseLabels(labels),
		labels.length,
		timeWindow,
		resolution,
		points,
	);
}

/**
 * The finest resolution whose bucket count fits a plot `width` pixels wide, else the
 * coarsest, over `labelCount` labels already read by `parseLabels`.
 */
export function automaticResolutionOf(
	times: readonly number[] | undefined,
	labelCount: number,
	timeWindow: ChartWindow | null,
	width: number,
): Resolution {
	return fittingResolutionOf(
		times,
		labelCount,
		timeWindow,
		"as-modelled",
		width,
	);
}

function fittingResolutionOf(
	times: readonly number[] | undefined,
	labelCount: number,
	timeWindow: ChartWindow | null,
	resolution: Resolution,
	points: number,
): Resolution {
	let coarsest = resolution;
	for (const candidate of RESOLUTIONS.slice(RESOLUTIONS.indexOf(resolution))) {
		const count =
			candidate === "as-modelled"
				? windowOf(labelCount, timeWindow).length
				: bucketStartsOf(times, timeWindow, candidate)?.length;
		if (count === undefined) continue;
		if (count <= points) return candidate;
		coarsest = candidate;
	}
	return coarsest;
}

export function timeQuery(
	labels: readonly string[],
	resolution: Resolution,
	timeWindow: ChartWindow | null,
	points: number,
): { offset: number; limit: number; bucket_starts?: number[] } {
	const { offset, length } = windowOf(labels.length, timeWindow);
	const starts = bucketStarts(
		labels,
		timeWindow,
		fittingResolution(labels, timeWindow, resolution, points),
	);
	return starts
		? { offset, limit: length, bucket_starts: starts }
		: { offset, limit: length };
}

/** The window as `[start, end)` snapshot indexes. */
export function windowBounds(
	timeWindow: ChartWindow | null,
	count: number,
): [number, number] {
	return timeWindow
		? [timeWindow.offset, timeWindow.offset + timeWindow.length]
		: [0, count];
}

/** The window over snapshots `[start, end)`; null when that is the whole period. */
export function spanWindow(
	start: number,
	end: number,
	count: number,
): ChartWindow | null {
	return start <= 0 && end >= count
		? null
		: { offset: start, length: end - start };
}

/** The plotted positions whose buckets overlap the window, as `[start, end)`. */
export function positionRange(
	positions: Snapshots,
	timeWindow: ChartWindow | null,
	count: number,
): [number, number] {
	if (!timeWindow) return [0, positions.length];
	const start = positions.findIndex(
		(_, position) =>
			positionEnd(positions, position, count) > timeWindow.offset,
	);
	const end = positions.findIndex(
		({ index }) => index >= timeWindow.offset + timeWindow.length,
	);
	return [
		start < 0 ? positions.length : start,
		end < 0 ? positions.length : end,
	];
}

/**
 * Snapshots `[from, to)` as positions among `positions`, which end at snapshot `end`: a
 * bucket's snapshots spread evenly from its position to the next, and snapshot `end`
 * maps to position `positions.length`. Undefined when none of them is plotted.
 */
export function shadedPositions(
	positions: Snapshots,
	end: number,
	from: number,
	to: number,
): [number, number] | undefined {
	const first = positions[0]?.index;
	if (first === undefined || to <= first || from >= end || to <= from)
		return undefined;
	const at = (snapshot: number) => {
		let position = 0;
		while (
			position < positions.length - 1 &&
			(positions[position + 1]?.index ?? end) <= snapshot
		)
			position++;
		const start = positions[position]?.index ?? end;
		const next = positions[position + 1]?.index ?? end;
		return next > start
			? position + (snapshot - start) / (next - start)
			: position;
	};
	return [at(Math.max(from, first)), at(Math.min(to, end))];
}

/** The snapshot after a plotted position's bucket: the next position's, or the period's end. */
export function positionEnd(
	positions: Snapshots,
	position: number,
	count: number,
): number {
	return positions[position + 1]?.index ?? count;
}

export function snapshotStep(labels: readonly string[]): number | undefined {
	const [first, second] = labels.slice(0, 2).map(parseLabel);
	return first === undefined || second === undefined
		? undefined
		: second - first;
}

/**
 * How many hours one snapshot lasts, where every label is a date and each is as far in
 * real time from the one before; undefined otherwise. The server states the same hours in
 * a rolling window's messages, from `find_step_hours` in `snapshot_windows.py`.
 */
export function stepHours(labels: readonly string[]): number | undefined {
	let step: number | undefined;
	let previous: number | undefined;
	for (const label of labels) {
		const wall = parseLabel(label);
		if (wall === undefined) return undefined;
		const instant = instantOf(label, wall);
		if (previous !== undefined) {
			const gap = instant - previous;
			if (gap <= 0 || (step !== undefined && gap !== step)) return undefined;
			step = gap;
		}
		previous = instant;
	}
	return step === undefined ? undefined : step / 3_600_000;
}

/**
 * The first snapshot at least a UTC day after (`direction` 1) or before (-1) `index`;
 * the next or previous snapshot when the labels are not dates.
 */
export function dayAway(
	labels: readonly string[],
	index: number,
	direction: 1 | -1,
): number {
	const times = parseLabels(labels);
	const from = times?.[index];
	if (!times || from === undefined)
		return Math.max(0, Math.min(labels.length - 1, index + direction));
	if (direction === 1) {
		const after = times.findIndex((time) => time >= from + DAY);
		return after < 0 ? labels.length - 1 : after;
	}
	// A clock that goes back repeats earlier times, so search back from `index`.
	for (let before = index - 1; before > 0; before--)
		if ((times[before] ?? 0) <= from - DAY) return before;
	return 0;
}

/** A snapshot's date as `1 Jan 2011`, with `, 00:00` when `hour`; a label that is not a date as it is. */
export function formatLabel(
	i18n: I18n,
	label: string,
	{ hour = false, year = true }: { hour?: boolean; year?: boolean } = {},
): string {
	const time = parseLabel(label);
	if (time === undefined) return label;
	return i18n.date(new Date(time), {
		day: "numeric",
		month: "short",
		year: year ? "numeric" : undefined,
		hour: hour ? "2-digit" : undefined,
		minute: hour ? "2-digit" : undefined,
		hourCycle: "h23",
		timeZone: "UTC",
	});
}

const showsHour = (snapshots: readonly { label: string }[]) =>
	(snapshotStep(snapshots.slice(0, 2).map((snapshot) => snapshot.label)) ??
		DAY) < DAY;

export function timeLabels(
	i18n: I18n,
	snapshots: readonly { label: string }[],
): string[] {
	const hour = showsHour(snapshots);
	return snapshots.map(({ label }) => formatLabel(i18n, label, { hour }));
}

export function timeLabel(
	i18n: I18n,
	snapshots: readonly { label: string }[],
	position: number,
): string | undefined {
	const label = snapshots[position]?.label;
	return label === undefined
		? undefined
		: formatLabel(i18n, label, { hour: showsHour(snapshots) });
}

/** The window's dates as the date pill prints them, `1 Jan – 31 Dec 2013`; undefined when the labels are not dates. */
export function formatWindow(
	i18n: I18n,
	labels: readonly string[],
	timeWindow: ChartWindow | null,
): string | undefined {
	const [start, end] = windowBounds(timeWindow, labels.length);
	const last = end - 1;
	const lastTime = parseLabel(labels[last] ?? "");
	if (parseLabel(labels[start] ?? "") === undefined || lastTime === undefined)
		return undefined;
	const hour = (snapshotStep(labels) ?? DAY) < DAY;
	const labelOf = (position: number) => labels[position] ?? "";
	const sameDay = labelOf(start).slice(0, 10) === labelOf(last).slice(0, 10);
	const sameYear = labelOf(start).slice(0, 4) === labelOf(last).slice(0, 4);
	return sameDay
		? hour
			? i18n._(
					msg`${formatLabel(i18n, labelOf(start), { hour })} – ${i18n.date(
						new Date(lastTime),
						{
							hour: "2-digit",
							minute: "2-digit",
							hourCycle: "h23",
							timeZone: "UTC",
						},
					)}`,
				)
			: formatLabel(i18n, labelOf(start))
		: i18n._(
				msg`${formatLabel(i18n, labelOf(start), { year: !sameYear })} – ${formatLabel(i18n, labelOf(last))}`,
			);
}
