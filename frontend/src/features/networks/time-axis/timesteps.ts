import { plural, t } from "@lingui/core/macro";
import { i18n } from "@/i18n";

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const UNITS = ["minutes", "hours", "days", "months", "years"] as const;

export type Unit = (typeof UNITS)[number];

export const LENGTH_UNITS = [
	"minutes",
	"hours",
	"days",
	"weeks",
	"months",
	"years",
] as const;

export type LengthUnit = (typeof LENGTH_UNITS)[number];

/** A length is no shorter than its step's unit: minutes only for a minute step, hours only under a day. */
export function lengthUnitsFor(unit: Unit): LengthUnit[] {
	const from = unit === "minutes" ? 0 : unit === "hours" ? 1 : 2;
	return LENGTH_UNITS.slice(from);
}

export type Connector = "for" | "until";

const FIXED_MS: Partial<Record<Unit, number>> = {
	minutes: MINUTE,
	hours: HOUR,
	days: DAY,
};

export const MINUTE_STEPS = ["1", "5", "10", "15", "20", "30"] as const;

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

// 100,000 rows at 160 bytes: well above any real label row, so only a wrong file reaches it.
export const MAX_LABELS_FILE_BYTES = 16 * 1024 * 1024;

const LABEL =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A label is a wall-clock time with no zone. Reading and writing it as UTC keeps a
// daylight-saving change in the browser's zone from moving an hour or a day.
function parseLabel(value: string): number | undefined {
	const match = LABEL.exec(value);
	if (match === null) {
		return undefined;
	}
	const [year, month, day, hour, minute, second] = match
		.slice(1, 7)
		.map((part) => Number(part ?? 0)) as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	if (hour > 23 || minute > 59 || second > 59) {
		return undefined;
	}
	// Not Date.UTC, which reads a year from 0 to 99 as 1900 to 1999.
	const at = new Date(0);
	at.setUTCFullYear(year, month - 1, day);
	if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) {
		return undefined;
	}
	at.setUTCHours(hour, minute, second, Number(`0.${match[7] ?? "0"}`) * 1000);
	return at.getTime();
}

const INSTANT =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

// Wider than parseLabel, which the axis editor relies on: a date alone is midnight,
// and a zone offset moves the time to UTC.
export function labelInstant(value: string): number | undefined {
	const match = INSTANT.exec(value);
	if (match === null) return undefined;
	const [, y, mo, d, h = "00", mi = "00", s = "00", fraction = "", zone] =
		match;
	const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(
		Number,
	) as [number, number, number, number, number, number];
	const end = new Date(0);
	end.setUTCFullYear(year, month, 0);
	const days = end.getUTCDate();
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > days ||
		hour > 23 ||
		minute > 59 ||
		second > 59
	)
		return undefined;
	const at = new Date(0);
	at.setUTCFullYear(year, month - 1, day);
	at.setUTCHours(
		hour,
		minute,
		second,
		Math.round(Number(`0.${fraction || "0"}`) * 1000),
	);
	if (zone === undefined || /^z$/i.test(zone)) return at.getTime();
	const [, sign, oh = "00", om = "00"] =
		/^([+-])(\d{2}):?(\d{2})?$/.exec(zone) ?? [];
	if (Number(oh) > 23 || Number(om) > 59) return undefined;
	const offset = (Number(oh) * 60 + Number(om)) * MINUTE;
	return sign === "-" ? at.getTime() + offset : at.getTime() - offset;
}

// Past the milliseconds a Date cannot hold, so the digits are compared as text.
function fractionOf(value: string): string {
	return LABEL.exec(value)?.[7]?.replace(/0+$/, "") ?? "";
}

function label(at: number): string {
	const iso = new Date(at).toISOString();
	const seconds = iso.slice(17, 19);
	return `${iso.slice(0, 10)} ${iso.slice(11, 16)}${seconds === "00" ? "" : `:${seconds}`}`;
}

/** A label in the app's form, `YYYY-MM-DD HH:MM`, with seconds only when not zero; text that is not a plain label is returned as it is. */
export function timestepLabel(value: string): string {
	const at = parseLabel(value);
	if (at === undefined) {
		return value;
	}
	const fraction = LABEL.exec(value)?.[7];
	return fraction === undefined
		? label(at)
		: `${new Date(at).toISOString().slice(0, 19).replace("T", " ")}.${fraction}`;
}

// The server's `_build_timestep_key`: its text groups of any decimal digits, as Python's
// `\d` reads them, with no calendar check, and a zone compared as written (`Z` and
// `+0000` as `+00:00`), so 10:00+01:00 is not 09:00Z.
const DATE_TIME =
	/^(\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2})[T ](\p{Nd}{2}:\p{Nd}{2})(?::(\p{Nd}{2})(?:\.(\p{Nd}+))?)?(Z|[+-]\p{Nd}{2}:?\p{Nd}{2})?$/u;

export function timestepKey(value: string): string {
	const match = DATE_TIME.exec(value);
	if (match === null) return `text:${value}`;
	const [, date, minute, second, fraction, zone] = match;
	const shownZone =
		zone === "Z"
			? "+00:00"
			: zone !== undefined && !zone.includes(":")
				? `${zone.slice(0, 3)}:${zone.slice(3)}`
				: (zone ?? "");
	return [
		date,
		minute,
		second ?? "00",
		(fraction ?? "").replace(/0+$/, ""),
		shownZone,
	].join("|");
}

export function isSameTimestep(first: string, second: string): boolean {
	return first === second || timestepKey(first) === timestepKey(second);
}

export function isSameAxis(
	first: readonly string[],
	second: readonly string[],
): boolean {
	return (
		first.length === second.length &&
		first.every((value, index) => isSameTimestep(value, second[index] ?? ""))
	);
}

export function everyProblem(every: string, unit: Unit): string | undefined {
	if (
		!/^\d+$/.test(every) ||
		!Number.isSafeInteger(Number(every)) ||
		Number(every) < 1
	) {
		switch (unit) {
			case "minutes":
				return t`Enter a whole number of minutes of at least 1.`;
			case "hours":
				return t`Enter a whole number of hours of at least 1.`;
			case "days":
				return t`Enter a whole number of days of at least 1.`;
			case "months":
				return t`Enter a whole number of months of at least 1.`;
			case "years":
				return t`Enter a whole number of years of at least 1.`;
		}
	}
	return unit === "minutes" &&
		!(MINUTE_STEPS as readonly string[]).includes(every)
		? t`Enter 1, 5, 10, 15, 20 or 30 minutes.`
		: undefined;
}

export function stepWords(every: string, unit: Unit): string {
	const n = Number(every);
	if (n === 1) {
		switch (unit) {
			case "minutes":
				return t`every minute`;
			case "hours":
				return t`hourly`;
			case "days":
				return t`daily`;
			case "months":
				return t`monthly`;
			case "years":
				return t`yearly`;
		}
	}
	if (unit === "days" && n === 7) {
		return t`weekly`;
	}
	if (unit === "months" && n === 3) {
		return t`quarterly`;
	}
	switch (unit) {
		case "minutes":
			return plural(n, { one: "every # minute", other: "every # minutes" });
		case "hours":
			return plural(n, { one: "every # hour", other: "every # hours" });
		case "days":
			return plural(n, { one: "every # day", other: "every # days" });
		case "months":
			return plural(n, { one: "every # month", other: "every # months" });
		case "years":
			return plural(n, { one: "every # year", other: "every # years" });
	}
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

export function addLength(start: number, n: number, unit: LengthUnit): number {
	switch (unit) {
		case "minutes":
			return start + n * MINUTE;
		case "hours":
			return start + n * HOUR;
		case "days":
			return start + n * DAY;
		case "weeks":
			return start + 7 * n * DAY;
		case "months":
			return addMonths(start, n);
		case "years":
			return addMonths(start, 12 * n);
	}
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

export interface AxisStep {
	every: string;
	unit: Unit;
}

export const isUnderADay = (unit: Unit) =>
	unit === "minutes" || unit === "hours";

/**
 * `start` is `YYYY-MM-DDTHH:MM`, as a `datetime-local` input writes it. `until` is the
 * same when the step is under a day, and its last step is at or before it; otherwise it
 * is a date, and its last step is on or before that day.
 */
export interface AxisSpan extends AxisStep {
	start: string;
	connector: Connector;
	length: string;
	lengthUnit: LengthUnit;
	until: string;
}

export function startProblem(span: AxisSpan): string | undefined {
	return parseLabel(span.start) === undefined ? t`Enter the start.` : undefined;
}

const LAST_MOMENT = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export function lengthProblem(span: AxisSpan): string | undefined {
	if (span.connector !== "for") {
		return undefined;
	}
	if (!/^\d+$/.test(span.length) || Number(span.length) < 1) {
		return t`Enter a whole number of at least 1.`;
	}
	const first = parseLabel(span.start);
	const step =
		first === undefined ? undefined : stepper(first, span.every, span.unit);
	if (first === undefined || step === undefined) {
		return undefined;
	}
	const last = step.at(Math.max(0, step.stepsTo(stopOf(span, first) - 1)));
	// NaN, from a length no Date can hold, fails the comparison too.
	return last <= LAST_MOMENT
		? undefined
		: t`The axis would pass the year 9999.`;
}

export function untilProblem(span: AxisSpan): string | undefined {
	if (span.connector !== "until") {
		return undefined;
	}
	const until = untilMoment(span);
	if (until === undefined) {
		return t`Enter the end date.`;
	}
	const first = parseLabel(span.start);
	const isBefore = isUnderADay(span.unit)
		? first !== undefined && until < first
		: startProblem(span) === undefined && span.until < span.start.slice(0, 10);
	return isBefore ? t`The end date is before the start.` : undefined;
}

function untilMoment(span: AxisSpan): number | undefined {
	if (isUnderADay(span.unit)) {
		return parseLabel(span.until);
	}
	return DATE.test(span.until) ? parseLabel(`${span.until}T00:00`) : undefined;
}

// The first moment past the axis: a step before it is on the axis, one at it is not.
function stopOf(span: AxisSpan, first: number): number {
	return span.connector === "for"
		? addLength(first, Number(span.length), span.lengthUnit)
		: (untilMoment(span) ?? first) + (isUnderADay(span.unit) ? 1 : DAY);
}

export interface AxisPlan {
	count: number;
	first: string;
	last: string;
	isOverLimit: boolean;
}

/** The axis the span makes, or undefined while a field holds a problem. */
export function planAxis(span: AxisSpan): AxisPlan | undefined {
	const first = parseLabel(span.start);
	if (
		first === undefined ||
		lengthProblem(span) !== undefined ||
		untilProblem(span) !== undefined
	) {
		return undefined;
	}
	const step = stepper(first, span.every, span.unit);
	if (step === undefined) {
		return undefined;
	}
	const steps = Math.max(0, step.stepsTo(stopOf(span, first) - 1));
	return {
		count: steps + 1,
		first: label(first),
		last: label(step.at(steps)),
		isOverLimit: steps + 1 > MAX_TIMESTEPS,
	};
}

export function limitProblem(span: AxisSpan): string | undefined {
	return planAxis(span)?.isOverLimit
		? t`At most ${i18n.number(MAX_TIMESTEPS)} steps.`
		: undefined;
}

/** The day of the month a month or year step starts on, when a shorter month lacks it. */
export function monthEndDay(span: AxisSpan): number | undefined {
	const first = parseLabel(span.start);
	if (
		first === undefined ||
		(span.unit !== "months" && span.unit !== "years")
	) {
		return undefined;
	}
	const day = new Date(first).getUTCDate();
	return day > 28 ? day : undefined;
}

export function generateTimesteps(span: AxisSpan): string[] {
	const plan = planAxis(span);
	const first = parseLabel(span.start);
	const step =
		first === undefined ? undefined : stepper(first, span.every, span.unit);
	if (plan === undefined || plan.isOverLimit || step === undefined) {
		return [];
	}
	return Array.from({ length: plan.count }, (_, index) =>
		label(step.at(index)),
	);
}

function stepsBetween(first: number, second: number): AxisStep[] {
	const steps: AxisStep[] = [];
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

interface Found extends AxisStep {
	first: number;
	at: (index: number) => number;
}

function findStep(labels: readonly string[]): Found | undefined {
	const times = labels.map(parseLabel);
	const [first, second] = times;
	if (first === undefined) {
		return undefined;
	}
	const next = labels.length < 2 ? first + HOUR : second;
	if (next === undefined) {
		return undefined;
	}
	for (const candidate of stepsBetween(first, next)) {
		const at = stepper(first, candidate.every, candidate.unit)?.at;
		if (at !== undefined && times.every((time, index) => time === at(index))) {
			return { ...candidate, first, at };
		}
	}
	return undefined;
}

/** The step between these labels, written in any date and time form, if they keep one. */
export function axisStep(labels: readonly string[]): AxisStep | undefined {
	const found = findStep(labels);
	return found === undefined
		? undefined
		: { every: found.every, unit: found.unit };
}

function lengthsFor(first: number, last: number, unit: LengthUnit): number[] {
	const unitMs = { minutes: MINUTE, hours: HOUR, days: DAY, weeks: 7 * DAY }[
		unit as "minutes" | "hours" | "days" | "weeks"
	];
	if (unitMs !== undefined) {
		return [Math.floor((last - first) / unitMs) + 1];
	}
	const apart = monthsApart(first, last);
	const whole = unit === "years" ? Math.floor(apart / 12) : apart;
	return [Math.max(1, whole), whole + 1];
}

/** The span that generates exactly these labels, if one does. */
export function spanOf(labels: readonly string[]): AxisSpan | undefined {
	const found = findStep(labels);
	// A span is written in minutes, so a label with seconds has no span.
	if (
		found === undefined ||
		found.first % MINUTE !== 0 ||
		labels.some((value) => fractionOf(value) !== "")
	) {
		return undefined;
	}
	const last = found.at(labels.length - 1);
	const next = found.at(labels.length);
	const until = isUnderADay(found.unit)
		? label(last).replace(" ", "T")
		: label(last).slice(0, 10);
	const step = { every: found.every, unit: found.unit };
	const start = label(found.first).replace(" ", "T");
	for (const unit of lengthUnitsFor(found.unit).reverse()) {
		const length = lengthsFor(found.first, last, unit).find((n) => {
			const stop = addLength(found.first, n, unit);
			return stop > last && stop <= next;
		});
		if (length !== undefined) {
			return {
				...step,
				start,
				connector: "for",
				length: String(length),
				lengthUnit: unit,
				until,
			};
		}
	}
	const byEnd: AxisSpan = {
		...step,
		start,
		connector: "until",
		length: "1",
		lengthUnit: "years",
		until,
	};
	return stopOf(byEnd, found.first) <= next ? byEnd : undefined;
}

export function labelsProblem(labels: readonly string[]): string | undefined {
	return labels.length > MAX_TIMESTEPS
		? t`At most ${i18n.number(MAX_TIMESTEPS)} timesteps; the file has ${i18n.number(labels.length)}.`
		: undefined;
}

export function defaultSpan(): AxisSpan {
	const year = new Date().getFullYear() + 1;
	return {
		start: `${year}-01-01T00:00`,
		connector: "for",
		length: "1",
		lengthUnit: "years",
		until: `${year}-12-31T23:00`,
		every: "1",
		unit: "hours",
	};
}

export function unitWord(unit: LengthUnit, count: number) {
	switch (unit) {
		case "minutes":
			return plural(count, { one: "minute", other: "minutes" });
		case "hours":
			return plural(count, { one: "hour", other: "hours" });
		case "days":
			return plural(count, { one: "day", other: "days" });
		case "weeks":
			return plural(count, { one: "week", other: "weeks" });
		case "months":
			return plural(count, { one: "month", other: "months" });
		case "years":
			return plural(count, { one: "year", other: "years" });
	}
}
