import { formatCount } from "#/lib/format-number";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const STEPS = {
	"15min": { label: "15 minutes", every: "every 15 minutes", ms: 15 * MINUTE },
	"30min": { label: "30 minutes", every: "every 30 minutes", ms: 30 * MINUTE },
	"1h": { label: "1 hour", every: "hourly", ms: HOUR },
	nh: { label: "N hours", every: undefined, ms: undefined },
	"1d": { label: "1 day", every: "daily", ms: 24 * HOUR },
} as const;

export type Step = keyof typeof STEPS;

export const MAX_TIMESTEPS = 100_000;

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// A label is a wall-clock time with no zone. Reading and writing it as UTC keeps a
// daylight-saving change in the browser's zone from moving an hour or a day.
function parseLabel(value: string): number | undefined {
	const match = LOCAL_MINUTE.exec(value);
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

export function hoursProblem(hours: string): string | undefined {
	return /^\d+$/.test(hours) && Number(hours) >= 1
		? undefined
		: "Enter a whole number of hours of at least 1.";
}

function stepMs(step: Step, hours: string): number | undefined {
	if (step !== "nh") {
		return STEPS[step].ms;
	}
	return hoursProblem(hours) === undefined ? Number(hours) * HOUR : undefined;
}

export function stepWords(step: Step, hours: string): string {
	if (step !== "nh") {
		return STEPS[step].every;
	}
	return Number(hours) === 1 ? "hourly" : `every ${Number(hours)} hours`;
}

export interface AxisSpan {
	start: string;
	end: string;
	step: Step;
	hours: string;
}

export type AxisPlan =
	| { count: number; first: string; last: string; endOnStep: boolean }
	| { problem: string };

export function planAxis({ start, end, step, hours }: AxisSpan): AxisPlan {
	const first = parseLabel(start);
	if (first === undefined) {
		return { problem: "Enter the start." };
	}
	const stop = parseLabel(end);
	if (stop === undefined) {
		return { problem: "Enter the end." };
	}
	if (stop < first) {
		return { problem: "The end is before the start." };
	}
	const ms = stepMs(step, hours);
	if (ms === undefined) {
		return { problem: "Enter a whole number of hours of at least 1." };
	}
	const steps = Math.floor((stop - first) / ms);
	const count = steps + 1;
	if (count > MAX_TIMESTEPS) {
		return {
			problem: `At most ${formatCount(MAX_TIMESTEPS)} timesteps; this makes ${formatCount(count)}.`,
		};
	}
	const last = first + steps * ms;
	return {
		count,
		first: label(first),
		last: label(last),
		endOnStep: last === stop,
	};
}

export function generateTimesteps(span: AxisSpan): string[] {
	const plan = planAxis(span);
	const first = parseLabel(span.start);
	const ms = stepMs(span.step, span.hours);
	if ("problem" in plan || first === undefined || ms === undefined) {
		return [];
	}
	return Array.from({ length: plan.count }, (_, index) =>
		label(first + index * ms),
	);
}

function stepOf(ms: number): Pick<AxisSpan, "step" | "hours"> | undefined {
	const named = (Object.keys(STEPS) as Step[]).find(
		(step) => STEPS[step].ms === ms,
	);
	if (named !== undefined) {
		return { step: named, hours: "3" };
	}
	return ms > 0 && ms % HOUR === 0
		? { step: "nh", hours: String(ms / HOUR) }
		: undefined;
}

/** The span that generates exactly these labels, if one does. */
export function spanOf(labels: readonly string[]): AxisSpan | undefined {
	const [first, second] = labels;
	const start = first === undefined ? undefined : parseLabel(first);
	if (first === undefined || start === undefined) {
		return undefined;
	}
	const next = second === undefined ? start + HOUR : parseLabel(second);
	const step = next === undefined ? undefined : stepOf(next - start);
	if (next === undefined || step === undefined) {
		return undefined;
	}
	const regular = labels.every(
		(value, index) => value === label(start + index * (next - start)),
	);
	return regular
		? { start: first, end: labels[labels.length - 1] ?? first, ...step }
		: undefined;
}

export function labelsProblem(labels: readonly string[]): string | undefined {
	return labels.length > MAX_TIMESTEPS
		? `At most ${formatCount(MAX_TIMESTEPS)} timesteps; the file has ${formatCount(labels.length)}.`
		: undefined;
}

export function defaultSpan(): AxisSpan {
	const year = new Date().getFullYear() + 1;
	return {
		start: `${year}-01-01T00:00`,
		end: `${year}-12-31T23:00`,
		step: "1h",
		hours: "3",
	};
}
