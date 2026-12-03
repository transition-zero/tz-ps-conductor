import { addLength } from "@/features/networks/time-axis/timesteps";

export type SliceUnit = "hours" | "days" | "weeks" | "months";

const DAY = 86_400_000;
const UNITS: readonly SliceUnit[] = ["hours", "days", "weeks", "months"];

// No units for labels that are not dates: such an axis has no length to measure.
export function sliceUnits(times: readonly number[] | undefined): SliceUnit[] {
	if (times === undefined) return [];
	const [first, second] = times;
	return first !== undefined && second !== undefined && second - first >= DAY
		? UNITS.slice(1)
		: [...UNITS];
}

export function endFor(
	times: readonly number[],
	from: number,
	length: number,
	unit: SliceUnit,
): number {
	const stop = addLength(times[from] ?? 0, length, unit);
	let end = from;
	while (end + 1 < times.length && (times[end + 1] ?? stop) < stop) end += 1;
	return end;
}

// The moment just past the range: the next snapshot's, or one step past the last.
function stopAfter(times: readonly number[], to: number): number {
	const next = times[to + 1];
	if (next !== undefined) return next;
	const step = (times[1] ?? 0) - (times[0] ?? 0);
	return (times[to] ?? 0) + step;
}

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
