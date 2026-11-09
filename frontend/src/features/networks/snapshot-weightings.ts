import { labelTime } from "./timesteps";

const HOUR = 3_600_000;

export function weightingLabel(name: string): string {
	return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

export function distinctValues(
	values: readonly number[],
): { value: number; count: number }[] {
	const counts = new Map<number, number>();
	for (const value of values) {
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return [...counts]
		.map(([value, count]) => ({ value, count }))
		.sort((a, b) => a.value - b.value);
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
	const times = labels.map(labelTime);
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
