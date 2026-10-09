import { formatCount } from "#/lib/format-number";
export const FREQUENCIES = {
	hourly: { label: "Hourly", milliseconds: 3_600_000 },
	daily: { label: "Daily", milliseconds: 86_400_000 },
} as const;

export type Frequency = keyof typeof FREQUENCIES;

export const MAX_TIMESTEPS = 100_000;

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// A label is a wall-clock time with no zone. Reading and writing it as UTC keeps a
// daylight-saving change in the browser's zone from moving an hour or a day.
function parseStart(start: string): number | undefined {
	const match = LOCAL_MINUTE.exec(start);
	if (match === null) {
		return undefined;
	}
	const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
		number,
		number,
		number,
		number,
		number,
	];
	// Not Date.UTC, which reads a year from 0 to 99 as 1900 to 1999.
	const at = new Date(0);
	at.setUTCFullYear(year, month - 1, day);
	at.setUTCHours(hour, minute, 0, 0);
	return at.getTime();
}

function label(at: number): string {
	return new Date(at).toISOString().slice(0, 16);
}

export function startProblem(start: string): string | undefined {
	return parseStart(start) === undefined
		? "Enter the first timestep."
		: undefined;
}

export function countProblem(count: string): string | undefined {
	if (count === "") {
		return undefined;
	}
	if (!/^\d+$/.test(count) || Number(count) < 1) {
		return "Enter a whole number of at least 1, or leave it empty.";
	}
	return Number(count) > MAX_TIMESTEPS
		? `At most ${formatCount(MAX_TIMESTEPS)} timesteps.`
		: undefined;
}

export function generateTimesteps(
	start: string,
	count: number,
	frequency: Frequency,
): string[] {
	const first = parseStart(start);
	if (first === undefined) {
		return [];
	}
	const step = FREQUENCIES[frequency].milliseconds;
	return Array.from({ length: count }, (_, index) =>
		label(first + index * step),
	);
}

export function lastTimestep(
	start: string,
	count: number,
	frequency: Frequency,
): string | undefined {
	const first = parseStart(start);
	return first === undefined || count < 1
		? undefined
		: label(first + (count - 1) * FREQUENCIES[frequency].milliseconds);
}

export function defaultStart(): string {
	return `${new Date().getFullYear() + 1}-01-01T00:00`;
}
