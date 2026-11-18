import { HOUR, readInstant } from "#/features/series/fit";
import { formatNumber, plural } from "#/lib/format-number";

export function weightingLabel(name: string): string {
	return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

// Grouped by the text shown, so two values that differ past the shown digits are one row.
export function distinctValues(
	values: readonly number[],
): { shown: string; count: number }[] {
	const groups = new Map<string, { least: number; count: number }>();
	for (const value of values) {
		const shown = formatNumber(value);
		const group = groups.get(shown);
		groups.set(shown, {
			least: Math.min(group?.least ?? value, value),
			count: (group?.count ?? 0) + 1,
		});
	}
	return [...groups]
		.sort(([, a], [, b]) => a.least - b.least)
		.map(([shown, { count }]) => ({ shown, count }));
}

export function uniformValue(values: readonly number[]): number | undefined {
	const [first] = values;
	return first !== undefined && values.every((value) => value === first)
		? first
		: undefined;
}

// PyPSA's set_snapshots(weightings_from_timedelta=True): the hours to the next
// snapshot, and the last repeats the one before it.
export function weightingsFromSpacing(
	labels: readonly string[],
): { hours: number[] } | { problem: string } {
	const times = labels.map((label) => readInstant(label)?.time);
	if (!times.every((time): time is number => time !== undefined)) {
		return {
			problem:
				"The snapshots must be dates and times to set weightings from their spacing.",
		};
	}
	if (times.length < 2) {
		return {
			problem:
				"The axis needs at least 2 snapshots to set weightings from their spacing.",
		};
	}
	const hours = times
		.slice(1)
		.map((time, index) => (time - (times[index] ?? time)) / HOUR);
	if (hours.some((each) => each <= 0)) {
		return {
			problem:
				"The snapshots must be in increasing time order to set weightings from their spacing.",
		};
	}
	return { hours: [...hours, hours[hours.length - 1] ?? 1] };
}

export function weightingProblem(text: string): string | undefined {
	if (text.trim() === "") {
		return undefined;
	}
	const value = Number(text);
	return Number.isFinite(value) && value >= 0
		? undefined
		: "Enter a number of 0 or more.";
}

// Compared as they read, so values that differ past the shown digits are one value.
export function describeWeighting(values: readonly number[]): string {
	const distinct = distinctValues(values);
	const [only] = distinct;
	if (distinct.length === 1 && only !== undefined) {
		return `${only.shown} at every snapshot`;
	}
	let least = Number.POSITIVE_INFINITY;
	let most = Number.NEGATIVE_INFINITY;
	for (const value of values) {
		least = Math.min(least, value);
		most = Math.max(most, value);
	}
	return `${formatNumber(least)} to ${formatNumber(most)}, ${plural(distinct.length, "value")}`;
}

export function isSameWeighting(
	left: readonly number[],
	right: readonly number[],
): boolean {
	return (
		left.length === right.length &&
		left.every(
			(value, at) =>
				formatNumber(value) === formatNumber(right[at] ?? Number.NaN),
		)
	);
}
