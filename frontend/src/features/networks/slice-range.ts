import { addLength } from "@/features/networks/time-axis/timesteps";

export type SliceUnit = "hours" | "days" | "weeks" | "months";

const DAY = 86_400_000;
const UNITS: readonly SliceUnit[] = ["hours", "days", "weeks", "months"];

/**
 * The units a slice's length can take: none for labels that are not dates, and no
 * hours on an axis that steps a day or more.
 */
export function sliceUnits(times: readonly number[] | undefined): SliceUnit[] {
	if (times === undefined) return [];
	const [first, second] = times;
	return first !== undefined && second !== undefined && second - first >= DAY
		? UNITS.slice(1)
		: [...UNITS];
}

/**
 * The index of the last snapshot a length from `from` keeps, inclusive, and never past
 * the end of the axis.
 * @example endFor(hourlyDay, 0, 6, "hours") // 5
 */
export function endFor(
	times: readonly number[],
	from: number,
	length: number,
	unit: SliceUnit,
): number {
	const stop = addLength(times[from] ?? 0, length, unit);
	// A length no Date can hold gives NaN, which every comparison below would refuse.
	if (!Number.isFinite(stop)) return times.length - 1;
	let end = from;
	while (end + 1 < times.length && (times[end + 1] ?? stop) < stop) end += 1;
	return end;
}

// The moment just past the range: the next snapshot's, or one last step past the end.
// The step is a calendar unit where the last gap is one, so a month of 30 days on a
// monthly axis is followed by a month, not by another 30 days.
function stopAfter(times: readonly number[], to: number): number {
	const next = times[to + 1];
	if (next !== undefined) return next;
	const at = times[to] ?? 0;
	const previous = times[to - 1] ?? at;
	const unit = [...UNITS]
		.reverse()
		.find((each) => addLength(previous, 1, each) === at);
	return unit === undefined ? at + (at - previous) : addLength(at, 1, unit);
}

/**
 * The length that keeps the range from `from` to `to`: the largest unit that reaches
 * its end exactly, or else the smallest unit's count rounded down, but at least one.
 * @example lengthFor(hourlyDay, 0, 23, ["hours", "days"]) // { length: 1, unit: "days" }
 */
export function lengthFor(
	times: readonly number[],
	from: number,
	to: number,
	units: readonly SliceUnit[],
): { length: number; unit: SliceUnit } {
	const start = times[from] ?? 0;
	const stop = stopAfter(times, to);
	const fits = (unit: SliceUnit) => {
		let length = 0;
		while (addLength(start, length + 1, unit) <= stop) length += 1;
		return length;
	};
	for (const unit of [...units].reverse()) {
		const length = fits(unit);
		if (length > 0 && addLength(start, length, unit) === stop)
			return { length, unit };
	}
	const unit = units[0] ?? "hours";
	return { length: Math.max(1, fits(unit)), unit };
}
