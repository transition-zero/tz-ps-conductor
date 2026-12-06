import { addLength } from "@/features/networks/time-axis/timesteps";

export type SliceUnit = "hours" | "days" | "weeks" | "months";

/**
 * An axis's snapshots as wall-clock times, for the calendar units, and as instants,
 * for hours, so an hour length counts real hours across a clock change.
 */
export interface SliceAxis {
	times: readonly number[];
	instants: readonly number[];
}

const DAY = 86_400_000;
const UNITS: readonly SliceUnit[] = ["hours", "days", "weeks", "months"];

/**
 * The units a slice's length can take: none for labels that are not dates, and no
 * hours on an axis whose every step is a day or more.
 */
export function sliceUnits(times: readonly number[] | undefined): SliceUnit[] {
	if (times === undefined) return [];
	const hourly =
		times.length < 2 ||
		times.some((time, index) => time - (times[index - 1] ?? -DAY) < DAY);
	return hourly ? [...UNITS] : UNITS.slice(1);
}

const scaleOf = (axis: SliceAxis, unit: SliceUnit) =>
	unit === "hours" ? axis.instants : axis.times;

/**
 * The index of the last snapshot a length from `from` keeps, inclusive, and never past
 * the end of the axis.
 * @example endFor(hourlyDay, 0, 6, "hours") // 5
 */
export function endFor(
	axis: SliceAxis,
	from: number,
	length: number,
	unit: SliceUnit,
): number {
	const times = scaleOf(axis, unit);
	const stop = addLength(times[from] ?? 0, length, unit);
	// A length no Date can hold gives NaN, which every comparison below would refuse.
	if (!Number.isFinite(stop)) return times.length - 1;
	let end = from;
	while (end + 1 < times.length && (times[end + 1] ?? stop) < stop) end += 1;
	return end;
}

/** A time's month counted from year 0, so two times share a month when equal. */
export function monthIndex(time: number): number {
	const date = new Date(time);
	return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

// The moment just past the range: the next snapshot's, or one last step past the end.
// An axis that steps by whole months is stepped from its first snapshot, as it was
// made, so short months and month ends do not shift the step past the last one.
function stopAfter(times: readonly number[], to: number): number {
	const next = times[to + 1];
	if (next !== undefined) return next;
	const at = times[to] ?? 0;
	const previous = times[to - 1] ?? at;
	const first = times[0] ?? at;
	const months = monthIndex(at) - monthIndex(previous);
	const onCadence =
		months > 0 &&
		times
			.slice(0, to + 1)
			.every(
				(time, index) => addLength(first, index * months, "months") === time,
			);
	if (onCadence) return addLength(first, (to + 1) * months, "months");
	return at + (at - previous);
}

/**
 * The length that keeps the range from `from` to `to`: the largest unit that reaches
 * its end exactly, or else the smallest unit's count rounded down, but at least one.
 * @example lengthFor(hourlyDay, 0, 23, ["hours", "days"]) // { length: 1, unit: "days" }
 */
export function lengthFor(
	axis: SliceAxis,
	from: number,
	to: number,
	units: readonly SliceUnit[],
): { length: number; unit: SliceUnit } {
	const fits = (unit: SliceUnit) => {
		const times = scaleOf(axis, unit);
		const start = times[from] ?? 0;
		const stop = stopAfter(times, to);
		let length = 0;
		while (addLength(start, length + 1, unit) <= stop) length += 1;
		return length;
	};
	for (const unit of [...units].reverse()) {
		const times = scaleOf(axis, unit);
		const length = fits(unit);
		if (
			length > 0 &&
			addLength(times[from] ?? 0, length, unit) === stopAfter(times, to)
		)
			return { length, unit };
	}
	const unit = units[0] ?? "hours";
	return { length: Math.max(1, fits(unit)), unit };
}
