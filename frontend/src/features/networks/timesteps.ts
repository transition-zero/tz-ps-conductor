import { formatCount } from "#/lib/format-number";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const UNITS = ["minutes", "hours", "days", "months", "years"] as const;

export type Unit = (typeof UNITS)[number];

const FIXED_MS: Partial<Record<Unit, number>> = {
	minutes: MINUTE,
	hours: HOUR,
	days: DAY,
};

const MINUTE_STEPS = [1, 5, 10, 15, 20, 30];

export const PRESETS = {
	Hourly: { every: "1", unit: "hours" },
	Daily: { every: "1", unit: "days" },
	Weekly: { every: "7", unit: "days" },
	Monthly: { every: "1", unit: "months" },
	Quarterly: { every: "3", unit: "months" },
	Yearly: { every: "1", unit: "years" },
} as const satisfies Record<string, { every: string; unit: Unit }>;

export type Preset = keyof typeof PRESETS;

export type StepChoice = Preset | "Custom";

export const STEP_CHOICES: readonly StepChoice[] = [
	...(Object.keys(PRESETS) as Preset[]),
	"Custom",
];

export function stepChoiceOf(every: string, unit: Unit): StepChoice {
	return (
		(Object.keys(PRESETS) as Preset[]).find(
			(preset) =>
				PRESETS[preset].every === every && PRESETS[preset].unit === unit,
		) ?? "Custom"
	);
}

export const MAX_TIMESTEPS = 100_000;

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const LOCAL_SECOND = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

// A label is a wall-clock time with no zone. Reading and writing it as UTC keeps a
// daylight-saving change in the browser's zone from moving an hour or a day.
function parseLabel(value: string, pattern = LOCAL_MINUTE): number | undefined {
	const match = pattern.exec(value);
	if (match === null) {
		return undefined;
	}
	const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [
		number,
		number,
		number,
		number,
		number,
	];
	const second = Number(match[6] ?? 0);
	// Not Date.UTC, which reads a year from 0 to 99 as 1900 to 1999.
	const at = new Date(0);
	at.setUTCFullYear(year, month - 1, day);
	at.setUTCHours(hour, minute, second, 0);
	return at.getTime();
}

function label(at: number): string {
	return new Date(at).toISOString().slice(0, 16);
}

export function everyProblem(every: string, unit: Unit): string | undefined {
	if (!/^\d+$/.test(every) || Number(every) < 1) {
		return `Enter a whole number of ${unit} of at least 1.`;
	}
	return unit === "minutes" && !MINUTE_STEPS.includes(Number(every))
		? "Enter 1, 5, 10, 15, 20 or 30 minutes."
		: undefined;
}

const SINGLE: Record<Unit, string> = {
	minutes: "every minute",
	hours: "hourly",
	days: "daily",
	months: "monthly",
	years: "yearly",
};

export function stepWords(every: string, unit: Unit): string {
	const n = Number(every);
	if (n === 1) {
		return SINGLE[unit];
	}
	if (unit === "days" && n === 7) {
		return "weekly";
	}
	return unit === "months" && n === 3 ? "quarterly" : `every ${n} ${unit}`;
}

function addMonths(start: number, months: number): number {
	const from = new Date(start);
	const total = from.getUTCMonth() + months;
	const year = from.getUTCFullYear() + Math.floor(total / 12);
	const month = total % 12;
	const lastDay = new Date(0);
	lastDay.setUTCFullYear(year, month + 1, 0);
	const at = new Date(start);
	at.setUTCFullYear(
		year,
		month,
		Math.min(from.getUTCDate(), lastDay.getUTCDate()),
	);
	return at.getTime();
}

function monthsApart(first: number, second: number): number {
	const from = new Date(first);
	const to = new Date(second);
	return (
		(to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
		to.getUTCMonth() -
		from.getUTCMonth()
	);
}

interface Stepper {
	at: (index: number) => number;
	stepsTo: (stop: number) => number;
}

function stepper(
	first: number,
	every: string,
	unit: Unit,
): Stepper | undefined {
	if (everyProblem(every, unit) !== undefined) {
		return undefined;
	}
	const n = Number(every);
	const fixed = FIXED_MS[unit];
	if (fixed !== undefined) {
		const ms = n * fixed;
		return {
			at: (index) => first + index * ms,
			stepsTo: (stop) => Math.floor((stop - first) / ms),
		};
	}
	const months = unit === "years" ? 12 * n : n;
	// From the start, never from the previous label, which would lose the 31st
	// after February: 31 Jan, 28 Feb, 31 Mar.
	const at = (index: number) => addMonths(first, index * months);
	return {
		at,
		stepsTo: (stop) => {
			const apart = monthsApart(first, stop);
			const steps = Math.floor(apart / months);
			return at(steps) > stop ? steps - 1 : steps;
		},
	};
}

export interface AxisSpan {
	start: string;
	end: string;
	every: string;
	unit: Unit;
}

export type AxisPlan =
	| { count: number; first: string; last: string; endOnStep: boolean }
	| { problem: string };

export function planAxis({ start, end, every, unit }: AxisSpan): AxisPlan {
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
	const step = stepper(first, every, unit);
	if (step === undefined) {
		return { problem: everyProblem(every, unit) ?? "" };
	}
	const steps = step.stepsTo(stop);
	const count = steps + 1;
	if (count > MAX_TIMESTEPS) {
		return {
			problem: `At most ${formatCount(MAX_TIMESTEPS)} timesteps; this makes ${formatCount(count)}.`,
		};
	}
	const last = step.at(steps);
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
	const step =
		first === undefined ? undefined : stepper(first, span.every, span.unit);
	if ("problem" in plan || step === undefined) {
		return [];
	}
	return Array.from({ length: plan.count }, (_, index) =>
		label(step.at(index)),
	);
}

function stepsBetween(
	first: number,
	second: number,
): Pick<AxisSpan, "every" | "unit">[] {
	const steps: Pick<AxisSpan, "every" | "unit">[] = [];
	const months = monthsApart(first, second);
	if (months >= 1 && addMonths(first, months) === second) {
		steps.push(
			months % 12 === 0
				? { every: String(months / 12), unit: "years" }
				: { every: String(months), unit: "months" },
		);
	}
	const ms = second - first;
	const unit = (["days", "hours", "minutes"] as const).find(
		(unit) => ms > 0 && ms % (FIXED_MS[unit] ?? 0) === 0,
	);
	if (unit !== undefined) {
		steps.push({ every: String(ms / (FIXED_MS[unit] ?? 1)), unit });
	}
	return steps;
}

/** The span that generates exactly these labels, if one does. */
export function spanOf(labels: readonly string[]): AxisSpan | undefined {
	const [first, second] = labels;
	const start =
		first === undefined ? undefined : parseLabel(first, LOCAL_SECOND);
	// The span is written in minutes, so a start with seconds has no span.
	if (start === undefined || start % MINUTE !== 0) {
		return undefined;
	}
	const next =
		second === undefined ? start + HOUR : parseLabel(second, LOCAL_SECOND);
	if (next === undefined) {
		return undefined;
	}
	const step = stepsBetween(start, next).find((candidate) => {
		const at = stepper(start, candidate.every, candidate.unit)?.at;
		return (
			at !== undefined &&
			labels.every((value, index) => {
				const expected = label(at(index));
				return value === expected || value === `${expected}:00`;
			})
		);
	});
	if (step === undefined) {
		return undefined;
	}
	const last = stepper(start, step.every, step.unit)?.at(labels.length - 1);
	return { start: label(start), end: label(last ?? start), ...step };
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
		every: "1",
		unit: "hours",
	};
}
