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

export const AUTOMATIC_NAMES = {
	"as-modelled": msg`Automatic (as modelled)`,
	daily: msg`Automatic (daily)`,
	weekly: msg`Automatic (weekly)`,
	monthly: msg`Automatic (monthly)`,
} as const;

const DAY = 86_400_000;
const LABEL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

/**
 * Reads a snapshot label's date and time as UTC, whatever offset it carries, so a
 * clock change cannot make a 23-hour day. Undefined when the label is not a date.
 */
export function parseLabel(label: string): number | undefined {
	const match = LABEL.exec(label);
	if (!match) return undefined;
	const [year, month, day, hour, minute] = match
		.slice(1)
		.map((part) => Number(part ?? 0));
	const time = Date.UTC(year ?? 0, (month ?? 0) - 1, day, hour, minute);
	const date = new Date(time);
	return date.getUTCMonth() === (month ?? 0) - 1 && date.getUTCDate() === day
		? time
		: undefined;
}

/** Every label's time, or undefined when any label is not a date. */
export function parseLabels(labels: readonly string[]): number[] | undefined {
	const times: number[] = [];
	for (const label of labels) {
		const time = parseLabel(label);
		if (time === undefined) return undefined;
		times.push(time);
	}
	return times;
}

function windowOf(labels: readonly string[], window: ChartWindow | null) {
	return window ?? { offset: 0, length: labels.length };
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
 * The first snapshot index of each bucket inside the window. Weeks run seven days
 * from the whole period's first day. Undefined for As modelled, or when the labels
 * are not dates.
 */
export function bucketStarts(
	labels: readonly string[],
	window: ChartWindow | null,
	resolution: Resolution,
): number[] | undefined {
	if (resolution === "as-modelled") return undefined;
	const times = parseLabels(labels);
	if (!times?.length) return undefined;
	const firstDay = Math.floor((times[0] ?? 0) / DAY);
	const { offset, length } = windowOf(labels, window);
	const starts: number[] = [];
	let previous: number | undefined;
	for (let index = offset; index < offset + length; index++) {
		const key = keyOf(resolution, times[index] ?? 0, firstDay);
		if (key !== previous) starts.push(index);
		previous = key;
	}
	return starts;
}

/** The resolutions the window's span allows: none but As modelled for labels that are not dates. */
export function resolutionsFor(
	labels: readonly string[],
	window: ChartWindow | null,
): Resolution[] {
	const times = parseLabels(labels);
	if (!times || times.length < 2) return ["as-modelled"];
	const step = (times[1] ?? 0) - (times[0] ?? 0);
	const { offset, length } = windowOf(labels, window);
	const span = (times[offset + length - 1] ?? 0) - (times[offset] ?? 0) + step;
	return RESOLUTIONS.filter(
		(resolution) =>
			resolution === "as-modelled" ||
			(resolution === "daily" && step < DAY && span > DAY) ||
			(resolution === "weekly" && span > 7 * DAY) ||
			(resolution === "monthly" && span > 31 * DAY),
	);
}

/** The finest resolution whose bucket count fits a plot this many pixels wide, else the coarsest offered. */
export function automaticResolution(
	labels: readonly string[],
	window: ChartWindow | null,
	width: number,
): Resolution {
	const offered = resolutionsFor(labels, window);
	return (
		offered.find(
			(resolution) =>
				(bucketStarts(labels, window, resolution)?.length ??
					windowOf(labels, window).length) <= width,
		) ??
		offered.at(-1) ??
		"as-modelled"
	);
}

/** The request's `time` part. */
export function timeQuery(
	labels: readonly string[],
	resolution: Resolution | "automatic",
	window: ChartWindow | null,
	width: number,
): { offset: number; limit: number; bucket_starts?: number[] } {
	const { offset, length } = windowOf(labels, window);
	const chosen =
		resolution === "automatic"
			? automaticResolution(labels, window, width)
			: resolution;
	const starts = bucketStarts(labels, window, chosen);
	return starts
		? { offset, limit: length, bucket_starts: starts }
		: { offset, limit: length };
}

type Snapshots = readonly { index: number; label: string }[];

/** The fewest snapshots a drag zooms to. */
export const MIN_ZOOM = 6;

/** The positions the window holds, as `[start, end)`. */
export function positionRange(
	snapshots: Snapshots,
	window: ChartWindow | null,
): [number, number] {
	if (!window) return [0, snapshots.length];
	const start = snapshots.findIndex(({ index }) => index >= window.offset);
	const end = snapshots.findIndex(
		({ index }) => index >= window.offset + window.length,
	);
	return [
		start < 0 ? snapshots.length : start,
		end < 0 ? snapshots.length : end,
	];
}

/** The window from position `from` to `to`, both held; null when they are the whole period. */
export function windowFor(
	snapshots: Snapshots,
	from: number,
	to: number,
): ChartWindow | null {
	const first = snapshots[from];
	const last = snapshots[to];
	if (!first || !last || (from === 0 && to === snapshots.length - 1))
		return null;
	const end = snapshots[to + 1]?.index ?? last.index + 1;
	return { offset: first.index, length: end - first.index };
}

/** The time between the first two snapshots, when their labels are dates. */
export function snapshotStep(snapshots: Snapshots): number | undefined {
	const [first, second] = snapshots.map(({ label }) => parseLabel(label));
	return first === undefined || second === undefined
		? undefined
		: second - first;
}

/** How many positions make a day, or one when the labels are not dates or a step is a day or more. */
export function positionsPerDay(snapshots: Snapshots): number {
	const step = snapshotStep(snapshots);
	return step && step < DAY ? Math.round(DAY / step) : 1;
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
