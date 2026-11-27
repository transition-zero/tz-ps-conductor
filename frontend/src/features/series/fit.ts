import { plural, t } from "@lingui/core/macro";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { guardFormula } from "@/components/data-grid/formula-guard";
import { i18n } from "@/i18n";
import {
	type CsvRead,
	type CsvRow,
	type CsvTable,
	parseCsv,
	readValue,
} from "@/lib/csv";
import { unguardFormula } from "@/lib/formula-guard";
import { noNumberIn } from "./csv";
import { andList } from "./list";

export type YearMatch = "calendar" | "position";
export type Between = "line" | "hold";
export type Finer = "mean" | "timestep";

export interface FitChoices {
	years: YearMatch;
	between: Between;
	finer: Finer;
}

export type TimeAxis =
	| {
			kind: "dated";
			labels: readonly string[];
			// Milliseconds since the epoch, each label read as UTC.
			times: Float64Array;
			step: number;
	  }
	| { kind: "labels"; labels: readonly string[] };

export interface FitColumns {
	time: number;
	values: readonly number[];
}

interface DatedFile {
	kind: "dated";
	start: number;
	end: number;
	step: number;
	zones: string[];
	repeated: number[];
	// The first `NAMED_TIMES` only; `missingCount` is how many.
	missing: number[];
	missingCount: number;
	// How many of them fall on the network's timesteps.
	missingInAxis: number;
	yearsDiffer: boolean;
	fileYear: number;
	axisYear: number;
	// Axis leap years whose 29 February takes the file's 28 February.
	fromFebruary28: number[];
	// File years whose 29 February no axis year has.
	leftOutLeapDays: number[];
	finer: boolean;
	outside: number;
	offGrid: number;
	// Set when the file's dates are in a locale's form.
	dateOrder: DateOrder | undefined;
}

interface LabelFile {
	kind: "labels";
	repeated: string[];
	offAxis: number;
}

export type FileFacts = DatedFile | LabelFile;

export interface FittedColumn {
	column: number;
	header: string | undefined;
	values: ExtendedFloat[];
	// The file's value at each of `Fit.pointXs`; NaN where the cell is empty or not finite.
	pointValues: Float64Array;
	// Counts of timesteps. `empty`: filled though the file has a row there, its values
	// all empty. `betweenReadings`: filled between two readings, as `Between` decides.
	// `heldStart` and `heldEnd`: the leading and trailing runs that hold the file's
	// first or last value; a leap day copying 28 February can hold more, mid-axis.
	empty: number;
	filled: number;
	betweenReadings: number;
	heldStart: number;
	heldEnd: number;
}

export type FittedColumnRead =
	| FittedColumn
	| { column: number; header: string | undefined; problem: string };

export interface Fit {
	axis: TimeAxis;
	file: FileFacts;
	choices: FitChoices;
	// The network a copy came from; undefined for a file.
	source: string | undefined;
	rows: number;
	headers: string[] | undefined;
	// The file's times moved onto the axis: seconds since the epoch on a dated axis, the
	// axis position on a label axis; NaN where a time is left out.
	pointXs: Float64Array;
	offers: { years: boolean; between: boolean; finer: boolean };
	columns: FittedColumnRead[];
}

export type FitRead = Fit | { problem: string };

const ISO =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

export const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A spreadsheet saves dates in its locale's form: 13/01/2030 0:00, 1/13/2030 12:00 AM or
// 13.01.2030 00:00:00. Which part is the day is decided for a whole file.
const LOCALE =
	/^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:\s*([AP])M)?)?$/i;

type DateOrder = "day" | "month";

const example = () =>
	t(
		i18n,
	)`Write times as 2030-01-01T00:00, 2030-01-01 00:00:00, 01/01/2030 00:00 or 2030-01-01T00:00+01:00.`;

interface Instant {
	time: number;
	// `+01:00` for a time given an offset other than UTC's.
	zone: string | undefined;
}

function isLeap(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysIn(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

type DateParts = [number, number, number, number, number, number];

function buildInstant(
	[year, month, day, hour, minute, second]: DateParts,
	fraction: string,
): number | undefined {
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > daysIn(year, month) ||
		hour > 23 ||
		minute > 59 ||
		second > 59
	) {
		return undefined;
	}
	const millis = Math.round(Number(`0.${fraction || "0"}`) * 1000);
	return Date.UTC(year, month - 1, day, hour, minute, second, millis);
}

function readLocaleInstant(
	text: string,
	order: DateOrder,
): Instant | undefined {
	const match = LOCALE.exec(text);
	if (match === null) {
		return undefined;
	}
	const [
		,
		first,
		,
		second,
		y,
		h = "0",
		mi = "00",
		s = "00",
		fraction = "",
		half,
	] = match;
	const [day, month] = order === "day" ? [first, second] : [second, first];
	let hour = Number(h);
	if (half !== undefined) {
		if (hour < 1 || hour > 12) {
			return undefined;
		}
		hour = (hour % 12) + (/^p$/i.test(half) ? 12 : 0);
	}
	const time = buildInstant(
		[Number(y), Number(month), Number(day), hour, Number(mi), Number(s)],
		fraction,
	);
	return time === undefined ? undefined : { time, zone: undefined };
}

/** ISO 8601, or with `order` also a locale's day-first or month-first form. */
export function readInstant(
	text: string,
	order?: DateOrder,
): Instant | undefined {
	const match = ISO.exec(text);
	if (match === null) {
		return order === undefined ? undefined : readLocaleInstant(text, order);
	}
	const [, y, mo, d, h = "00", mi = "00", s = "00", fraction = "", zone] =
		match;
	const local = buildInstant(
		[y, mo, d, h, mi, s].map(Number) as DateParts,
		fraction,
	);
	if (local === undefined) {
		return undefined;
	}
	if (zone === undefined || /^z$/i.test(zone)) {
		return { time: local, zone: undefined };
	}
	const [, sign, oh = "00", om = "00"] =
		/^([+-])(\d{2}):?(\d{2})?$/.exec(zone) ?? [];
	if (Number(oh) > 23 || Number(om) > 59) {
		return undefined;
	}
	const offset = (Number(oh) * 60 + Number(om)) * 60_000;
	if (offset === 0) {
		return { time: local, zone: undefined };
	}
	return {
		time: sign === "-" ? local + offset : local - offset,
		zone: `${sign}${oh}:${om}`,
	};
}

function isDateShaped(text: string): boolean {
	return ISO.test(text) || LOCALE.test(text);
}

function readsAsTime(text: string): boolean {
	return (
		readInstant(text, "day") !== undefined ||
		readInstant(text, "month") !== undefined
	);
}

// The browser's own locale, since a spreadsheet saves in the operating system's, not the
// app's.
function browserDateOrder(): DateOrder {
	// biome-ignore lint/plugin: reads the browser's date order to parse a file, not to format text
	const types = new Intl.DateTimeFormat(navigator.language)
		.formatToParts(new Date(2000, 0, 31))
		.map(({ type }) => type);
	return types.indexOf("day") < types.indexOf("month") ? "day" : "month";
}

// `order` is undefined when no time is in a locale's form.
function readDateOrder(
	body: readonly Point[],
	time: number,
): { order: DateOrder | undefined } | { problem: string } {
	let local = false;
	let dayFirst: { row: number; text: string } | undefined;
	let monthFirst: { row: number; text: string } | undefined;
	for (const { row, cells } of body) {
		const text = cell(cells, time);
		const match = LOCALE.exec(text);
		if (match === null) {
			continue;
		}
		local = true;
		const [first, second] = [Number(match[1]), Number(match[3])];
		if (first > 12 && second <= 12) {
			dayFirst ??= { row, text };
		}
		if (second > 12 && first <= 12) {
			monthFirst ??= { row, text };
		}
	}
	if (dayFirst !== undefined && monthFirst !== undefined) {
		const [dayRow, dayDate] = [i18n.number(dayFirst.row), dayFirst.text];
		const [monthRow, monthDate] = [
			i18n.number(monthFirst.row),
			monthFirst.text,
		];
		return {
			problem:
				dayFirst.row < monthFirst.row
					? t(
							i18n,
						)`Row ${dayRow}'s date ${dayDate} puts the day first, but row ${monthRow}'s ${monthDate} puts the month first.`
					: t(
							i18n,
						)`Row ${monthRow}'s date ${monthDate} puts the month first, but row ${dayRow}'s ${dayDate} puts the day first.`,
		};
	}
	if (!local) {
		return { order: undefined };
	}
	return {
		order: dayFirst ? "day" : monthFirst ? "month" : browserDateOrder(),
	};
}

function modeStep(times: readonly number[]): number {
	const counts = new Map<number, number>();
	let best = 0;
	let most = 0;
	for (let index = 1; index < times.length; index += 1) {
		const step = (times[index] as number) - (times[index - 1] as number);
		const count = (counts.get(step) ?? 0) + 1;
		counts.set(step, count);
		if (count > most || (count === most && step < best)) {
			best = step;
			most = count;
		}
	}
	return best;
}

export function readAxis(labels: readonly string[]): TimeAxis {
	const times = new Float64Array(labels.length);
	for (const [index, label] of labels.entries()) {
		const instant = readInstant(label.trim());
		if (instant === undefined) {
			return { kind: "labels", labels };
		}
		times[index] = instant.time;
	}
	const step =
		times.length > 1 ? (times[1] as number) - (times[0] as number) : 0;
	for (let index = 1; index < times.length; index += 1) {
		if (
			step <= 0 ||
			(times[index] as number) - (times[index - 1] as number) !== step
		) {
			return { kind: "labels", labels };
		}
	}
	return labels.length === 0
		? { kind: "labels", labels }
		: { kind: "dated", labels, times, step };
}

// On a label axis, a row holding one of its labels in the column where the first row
// below with a label holds it is data; a component may be named like a label. With no
// label below, a label in any column counts.
function holdsLabel(
	{ cells }: CsvRow,
	below: readonly CsvRow[],
	axis: TimeAxis | undefined,
): boolean {
	if (axis?.kind !== "labels") {
		return false;
	}
	const labels = new Set(axis.labels);
	const labelled = (row: readonly string[]) =>
		row.findIndex((_, index) => labels.has(cell(row, index)));
	for (const row of below) {
		const column = labelled(row.cells);
		if (column >= 0) {
			return labels.has(cell(cells, column));
		}
	}
	return labelled(cells) >= 0;
}

function cell(cells: readonly string[], column: number): string {
	return unguardFormula((cells[column] ?? "").trim());
}

// A component may be named like a spreadsheet's date, so those count as names here;
// the callers rule out a date under the time column.
function isHeader(cells: readonly string[], delimiter: string): boolean {
	return (
		cells.some((text) => text.trim() !== "") &&
		cells.every(
			(text) =>
				readValue(text, delimiter) === undefined &&
				readInstant(unguardFormula(text.trim())) === undefined,
		)
	);
}

// A second header row may name a column like an ISO date; the caller rules out a date
// under the time column.
function isNamesRow(cells: readonly string[], delimiter: string): boolean {
	return (
		cells.some((text) => text.trim() !== "") &&
		cells.every((text) => readValue(text, delimiter) === undefined)
	);
}

function isBlankRow({ cells }: CsvRow): boolean {
	return cells.every((text) => text.trim() === "");
}

type HeaderRow = { at: number; certain: boolean } | undefined;

// The first row that is not blank, when it holds names. `certain` is false for a row
// that is names only because its time cell is a word over a column of dates, as
// `Timestep,123`: the values under a numeric name make it unsure, though as data it
// could never fit.
function headerRow(table: CsvTable, axis: TimeAxis | undefined): HeaderRow {
	const at = table.rows.findIndex((row) => !isBlankRow(row));
	const first = table.rows[at];
	const second = table.rows.slice(at + 1).find((row) => !isBlankRow(row));
	if (
		first === undefined ||
		holdsLabel(first, table.rows.slice(at + 1), axis)
	) {
		return undefined;
	}
	// A date under the second row's time column makes the first row data, wherever
	// that column sits; a component named like a date heads a value column instead.
	const time =
		second?.cells.findIndex((_, index) =>
			readsAsTime(cell(second.cells, index)),
		) ?? -1;
	if (time < 0) {
		return isHeader(first.cells, table.delimiter)
			? { at, certain: true }
			: undefined;
	}
	const named = cell(first.cells, time);
	if (isDateShaped(named) || readValue(named, table.delimiter) !== undefined) {
		return undefined;
	}
	const noValue = first.cells.every(
		(text) => readValue(text, table.delimiter) === undefined,
	);
	if (named === "") {
		return noValue ? { at, certain: true } : undefined;
	}
	return { at, certain: noValue };
}

function bodyRows(table: CsvTable, axis?: TimeAxis): CsvRow[] {
	return table.rows.slice((headerRow(table, axis)?.at ?? -1) + 1);
}

/**
 * The first row's names, blank rows above it skipped, when it holds no value and no
 * time, or when its time cell is a word over a column of dates. With a label `axis`, a
 * first row holding one of its labels is data.
 */
export function tableHeaders(
	table: CsvTable,
	axis?: TimeAxis,
): string[] | undefined {
	const header = table.rows[headerRow(table, axis)?.at ?? -1];
	return header === undefined
		? undefined
		: Array.from({ length: table.columns }, (_, index) =>
				cell(header.cells, index),
			);
}

/**
 * Reads a CSV, with a second header row (region, then technology) joined into the first,
 * one name per column with a space between the parts. A first-row name over blank cells
 * heads them too, as a merged cell is saved, and a pandas frame's third row, the index
 * name alone above a timed row, names the time column. With `axis`, a first or second row
 * holding one of its labels is data, so its value is checked rather than joined.
 */
export function readSeriesTable(text: string, axis?: TimeAxis): CsvRead {
	const table = parseCsv(text);
	if ("problem" in table) {
		return table;
	}
	const rows = table.rows.slice(
		Math.max(
			table.rows.findIndex((row) => !isBlankRow(row)),
			0,
		),
	);
	const [first, second, third] = rows;
	const secondColumn = timeColumnOf({ ...table, rows: rows.slice(2) }, axis);
	if (
		first === undefined ||
		second === undefined ||
		third === undefined ||
		!isHeader(first.cells, table.delimiter) ||
		!isNamesRow(second.cells, table.delimiter) ||
		// A date in the body's time column makes the second row data, even one no
		// calendar has, so the fit refuses it rather than a header hiding it.
		isDateShaped(cell(second.cells, secondColumn)) ||
		holdsLabel(first, rows.slice(1), axis) ||
		holdsLabel(second, rows.slice(2), axis)
	) {
		return table;
	}
	const rest = rows.slice(3);
	const restTime = timeColumnOf({ ...table, rows: rest }, axis);
	const indexName =
		isHeader(third.cells, table.delimiter) &&
		third.cells.filter((text) => text.trim() !== "").length === 1 &&
		!holdsLabel(third, rest, axis) &&
		cell(third.cells, restTime) !== "" &&
		readsAsTime(cell(rest[0]?.cells ?? [], restTime))
			? third
			: undefined;
	const body = rows.slice(indexName === undefined ? 2 : 3);
	const time = timeColumnOf({ ...table, rows: body }, axis);
	let region = "";
	const joined = Array.from({ length: table.columns }, (_, index) => {
		if (index === time) {
			return indexName === undefined
				? [cell(first.cells, index), cell(second.cells, index)]
						.filter((part) => part !== "")
						.join(" ")
				: cell(indexName.cells, index);
		}
		region = cell(first.cells, index) || region;
		return [region, cell(second.cells, index)]
			.filter((part) => part !== "")
			.join(" ");
	});
	return {
		...table,
		rows: [{ ...first, cells: joined.map(guardFormula) }, ...body],
	};
}

/** With a label `axis`, a first row holding one of its labels is data, as in the fit. */
export function blankColumns(table: CsvTable, axis?: TimeAxis): Set<number> {
	const body = bodyRows(table, axis);
	return new Set(
		Array.from({ length: table.columns }, (_, index) => index).filter((index) =>
			body.every(({ cells }) => cell(cells, index) === ""),
		),
	);
}

/**
 * The first column whose first value row reads as a date and time, else the first.
 */
export function timeColumnOf(table: CsvTable, axis?: TimeAxis): number {
	const row = bodyRows(table, axis).find((candidate) => !isBlankRow(candidate));
	const found = Array.from({ length: table.columns }, (_, index) =>
		readsAsTime(cell(row?.cells ?? [], index)),
	).findIndex(Boolean);
	return Math.max(found, 0);
}

/**
 * A lone numeric column holding one value per timestep, as a table keyed by the
 * network's own timesteps.
 */
export function byTimestep(
	table: CsvTable,
	labels: readonly string[],
): CsvTable | undefined {
	if (table.columns !== 1) {
		return undefined;
	}
	const axis: TimeAxis = { kind: "labels", labels };
	const head = table.rows[headerRow(table, axis)?.at ?? -1];
	const body = bodyRows(table, axis);
	if (
		body.length !== labels.length ||
		body.some(
			({ cells }) => readValue(cells[0] ?? "", table.delimiter) === undefined,
		)
	) {
		return undefined;
	}
	const rows = body.map(({ row, cells }, index) => ({
		row,
		cells: [guardFormula(labels[index] ?? ""), cells[0] ?? ""],
	}));
	return {
		...table,
		columns: 2,
		rows:
			head !== undefined
				? [{ row: head.row, cells: ["", head.cells[0] ?? ""] }, ...rows]
				: rows,
	};
}

/**
 * A paste or file's value columns when each fits `axis` as it stands: every timestep
 * takes the table's own value at it, so there is nothing to choose, match or fill.
 * `time` is the column the fit read as the times.
 */
export function exactFit(
	table: CsvTable,
	axis: TimeAxis,
): { time: number; columns: FittedColumn[] } | undefined {
	const positional = byTimestep(table, axis.labels);
	const parsed = positional ?? table;
	const time = positional === undefined ? timedColumn(parsed, axis) : 0;
	if (time === undefined || headerRow(parsed, axis)?.certain === false) {
		return undefined;
	}
	const blank = blankColumns(parsed, axis);
	const values = Array.from(
		{ length: parsed.columns },
		(_, index) => index,
	).filter((index) => index !== time && !blank.has(index));
	if (values.length === 0) {
		return undefined;
	}
	const fit = fitTable(parsed, { time, values }, axis, {
		years: "calendar",
		between: "line",
		finer: "mean",
	});
	if ("problem" in fit) {
		return undefined;
	}
	const columns = fit.columns.filter(
		(column): column is FittedColumn => "values" in column,
	);
	const judged =
		fit.file.kind === "dated" && onAxis(parsed, time, axis)
			? { ...fit, file: { ...fit.file, zones: [] } }
			: fit;
	return columns.length === fit.columns.length &&
		columns.every((column) => isExactFit(judged, column))
		? { time, columns }
		: undefined;
}

// True when each row's time is the axis's own instant at the same position, so a zone
// the times are written in converts nothing: Copy all of an axis whose labels carry an
// offset pastes back those same labels.
function onAxis(table: CsvTable, time: number, axis: TimeAxis): boolean {
	if (axis.kind !== "dated") {
		return false;
	}
	const body = bodyRows(table, axis).filter(
		({ cells }) => cell(cells, time) !== "",
	);
	return (
		body.length === axis.times.length &&
		body.every(
			({ cells }, index) =>
				readInstant(cell(cells, time))?.time === axis.times[index],
		)
	);
}

// The columns that could hold the times. On a label axis, those whose every cell is a
// label, and a column of numbers only under a header row, as an axis numbered 0, 1, 2…
// would otherwise take pasted whole numbers for times; else the first column of dates.
function timeColumns(table: CsvTable, axis: TimeAxis): number[] {
	const headed = tableHeaders(table, axis) !== undefined;
	const body = bodyRows(table, axis).filter((row) => !isBlankRow(row));
	if (body.length === 0) {
		return [];
	}
	const columns = Array.from({ length: table.columns }, (_, index) => index);
	if (axis.kind === "labels") {
		const labels = new Set(axis.labels);
		return columns.filter((index) =>
			body.every(({ cells }) => {
				const text = cell(cells, index);
				return (
					labels.has(text) &&
					(headed || readValue(text, table.delimiter) === undefined)
				);
			}),
		);
	}
	return columns
		.filter((index) => readsAsTime(cell(body[0]?.cells ?? [], index)))
		.slice(0, 1);
}

function timedColumn(table: CsvTable, axis: TimeAxis): number | undefined {
	const found = timeColumns(table, axis);
	return found.length === 1 ? found[0] : undefined;
}

/**
 * Two columns or more, any of which could hold the times, from the first row or the
 * second, as under a header row the reader cannot tell for one; the dialog then shows
 * what it made of the table.
 */
export function holdsTimes(table: CsvTable, axis: TimeAxis): boolean {
	return (
		table.columns > 1 &&
		(timeColumns(table, axis).length > 0 ||
			timeColumns({ ...table, rows: table.rows.slice(1) }, axis).length > 0)
	);
}

interface Point {
	row: number;
	cells: readonly string[];
}

// A step's file points, the half-open interval [lo, hi) of the sorted points, and the
// time it reads between points when that interval holds no value.
interface Slot {
	lo: number;
	hi: number;
	at: number;
}

interface Layout {
	file: FileFacts;
	points: Point[];
	// Each point's time, in the units `bracket` compares: ms when dated, else position.
	pointTimes: Float64Array;
	pointXs: Float64Array;
	slots: Slot[];
}

function datedLayout(
	body: readonly Point[],
	time: number,
	axis: Extract<TimeAxis, { kind: "dated" }>,
	choices: FitChoices,
	dateOrder: DateOrder | undefined,
	source?: string,
): Layout | { problem: string } {
	const read: { point: Point; time: number }[] = [];
	const zones = new Set<string>();
	for (const point of body) {
		const text = cell(point.cells, time);
		const instant = readInstant(text, dateOrder);
		if (instant === undefined) {
			const row = i18n.number(point.row);
			const hint = example();
			return {
				problem:
					source === undefined
						? t(i18n)`Row ${row}'s time ${text} is not a date and time. ${hint}`
						: t(i18n)`${source}'s timestep ${row} is not a date and time.`,
			};
		}
		if (instant.zone !== undefined) {
			zones.add(instant.zone);
		}
		read.push({ point, time: instant.time });
	}
	read.sort((a, b) => a.time - b.time);
	const points: Point[] = [];
	const times: number[] = [];
	const repeated: number[] = [];
	for (const { point, time: at } of read) {
		if (times.at(-1) === at) {
			if (repeated.at(-1) !== at) {
				repeated.push(at);
			}
			continue;
		}
		points.push(point);
		times.push(at);
	}
	const step = modeStep(times);
	const missing: number[] = [];
	let missingCount = 0;
	if (step > 0) {
		for (let index = 1; index < times.length; index += 1) {
			const before = times[index - 1] as number;
			const gap = (times[index] as number) - before;
			if (gap > step && gap % step === 0) {
				missingCount += gap / step - 1;
				for (
					let at = before + step;
					missing.length < NAMED_TIMES && at < (times[index] as number);
					at += step
				) {
					missing.push(at);
				}
			}
		}
	}
	const start = times[0] as number;
	const end = times.at(-1) as number;
	const axisStart = axis.times[0] as number;
	const axisEnd = axis.times.at(-1) as number;
	const yearsDiffer =
		end < axisStart || start >= axisEnd + Math.max(axis.step, 1);
	const fileYear = new Date((start + end) / 2).getUTCFullYear();
	const axisYear = new Date((axisStart + axisEnd) / 2).getUTCFullYear();
	const offset = fileYear - axisYear;
	const mode = yearsDiffer ? choices.years : "same";

	const fromFebruary28 = new Set<number>();
	const toFile = (at: number): number => {
		if (mode === "same") {
			return at;
		}
		if (mode === "position") {
			return at - axisStart + start;
		}
		const date = new Date(at);
		const year = date.getUTCFullYear() + offset;
		let day = date.getUTCDate();
		if (date.getUTCMonth() === 1 && day === 29 && !isLeap(year)) {
			fromFebruary28.add(date.getUTCFullYear());
			day = 28;
		}
		return Date.UTC(
			year,
			date.getUTCMonth(),
			day,
			date.getUTCHours(),
			date.getUTCMinutes(),
			date.getUTCSeconds(),
			date.getUTCMilliseconds(),
		);
	};
	const leftOutLeapDays = new Set<number>();
	const toAxis = (at: number): number => {
		if (mode === "same") {
			return at;
		}
		if (mode === "position") {
			return at - start + axisStart;
		}
		const date = new Date(at);
		const year = date.getUTCFullYear() - offset;
		if (date.getUTCMonth() === 1 && date.getUTCDate() === 29 && !isLeap(year)) {
			leftOutLeapDays.add(date.getUTCFullYear());
			return Number.NaN;
		}
		date.setUTCFullYear(year);
		return date.getTime();
	};

	const pointTimes = Float64Array.from(times);
	const pointXs = new Float64Array(times.length);
	let outside = 0;
	for (const [index, at] of times.entries()) {
		const x = toAxis(at);
		if (
			!Number.isNaN(x) &&
			(x < axisStart || x >= axisEnd + Math.max(axis.step, 1))
		) {
			outside += 1;
		}
		pointXs[index] = x / 1000;
	}
	const slots: Slot[] = Array.from(axis.times, (at) => {
		const mapped = toFile(at);
		return {
			lo: firstAtLeast(pointTimes, mapped),
			hi: firstAtLeast(pointTimes, mapped + Math.max(axis.step, 1)),
			at: mapped,
		};
	});
	const windowStart = slots[0]?.at ?? 0;
	const windowEnd = (slots.at(-1)?.at ?? 0) + Math.max(axis.step, 1);
	let missingInAxis = 0;
	if (step > 0) {
		for (let index = 1; index < times.length; index += 1) {
			const before = times[index - 1] as number;
			const gap = (times[index] as number) - before;
			if (gap > step && gap % step === 0) {
				const first = Math.max(1, Math.ceil((windowStart - before) / step));
				const last = Math.min(
					gap / step - 1,
					Math.ceil((windowEnd - before) / step) - 1,
				);
				missingInAxis += Math.max(0, last - first + 1);
			}
		}
	}
	const slotTimes = new Set(slots.map((slot) => slot.at));
	let offGrid = 0;
	for (const at of pointTimes) {
		if (!slotTimes.has(at)) {
			offGrid += 1;
		}
	}
	return {
		file: {
			kind: "dated",
			start,
			end,
			step,
			zones: [...zones].sort(),
			repeated,
			missing,
			missingCount,
			missingInAxis,
			yearsDiffer,
			fileYear,
			axisYear,
			fromFebruary28: [...fromFebruary28],
			leftOutLeapDays: [...leftOutLeapDays],
			finer: step > 0 && axis.step > 0 && step < axis.step,
			outside,
			offGrid,
			dateOrder,
		},
		points,
		pointTimes,
		pointXs,
		slots,
	};
}

// A label that reads as a zone-free date-time matches however its seconds and separator
// are written; any other label matches exactly.
function labelKey(label: string, dateOrder?: DateOrder): string {
	const instant = readInstant(label, dateOrder);
	return instant === undefined || instant.zone !== undefined
		? label
		: `@${instant.time}`;
}

function labelLayout(
	body: readonly Point[],
	time: number,
	axis: Extract<TimeAxis, { kind: "labels" }>,
	dateOrder: DateOrder | undefined,
): Layout {
	const literal = new Map<string, number>();
	const instants = new Map<string, number>();
	for (const [position, label] of axis.labels.entries()) {
		literal.set(label, position);
		const key = labelKey(label);
		if (key !== label && !instants.has(key)) {
			instants.set(key, position);
		}
	}
	const byPosition = new Map<number, Point>();
	const repeated: string[] = [];
	let offAxis = 0;
	for (const point of body) {
		const label = cell(point.cells, time);
		const instant = readInstant(label, dateOrder);
		const position =
			literal.get(label) ??
			(instant === undefined || instant.zone !== undefined
				? undefined
				: instants.get(`@${instant.time}`));
		if (position === undefined) {
			offAxis += 1;
		} else if (byPosition.has(position)) {
			repeated.push(label);
		} else {
			byPosition.set(position, point);
		}
	}
	const order = [...byPosition.keys()].sort((a, b) => a - b);
	const pointTimes = Float64Array.from(order);
	return {
		file: { kind: "labels", repeated, offAxis },
		points: order.map((position) => byPosition.get(position) as Point),
		pointTimes,
		pointXs: Float64Array.from(order),
		slots: axis.labels.map((_, position) => ({
			lo: firstAtLeast(pointTimes, position),
			hi: firstAtLeast(pointTimes, position + 1),
			at: position,
		})),
	};
}

function firstAtLeast(xs: Float64Array, x: number): number {
	let low = 0;
	let high = xs.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if ((xs[middle] as number) < x) {
			low = middle + 1;
		} else {
			high = middle;
		}
	}
	return low;
}

function asNumber(value: ExtendedFloat): number {
	return typeof value === "number" ? value : Number(value);
}

function asValue(value: number): ExtendedFloat {
	if (Number.isNaN(value)) {
		return "NaN";
	}
	if (value === Number.POSITIVE_INFINITY) {
		return "Infinity";
	}
	return value === Number.NEGATIVE_INFINITY ? "-Infinity" : value;
}

function fitColumn(
	layout: Layout,
	column: number,
	header: string | undefined,
	delimiter: string,
	between: Between,
	finer: Finer,
): FittedColumnRead {
	const { points, pointTimes, slots } = layout;
	const number = i18n.number(column + 1);
	const name = header ?? t(i18n)`column ${number}`;
	const values: (number | undefined)[] = [];
	const refused: number[] = [];
	let blanks = 0;
	for (const { row, cells } of points) {
		const text = (cells[column] ?? "").trim();
		if (text === "") {
			blanks += 1;
			values.push(undefined);
			continue;
		}
		const value = readValue(text, delimiter);
		if (value === undefined) {
			refused.push(row);
		}
		values.push(value === undefined ? undefined : asNumber(value));
	}
	if (refused.length > 0) {
		return {
			column,
			header,
			problem: noNumberIn(refused, name),
		};
	}
	if (blanks === points.length) {
		return { column, header, problem: t(i18n)`${name} holds no values.` };
	}
	const previous = new Int32Array(points.length);
	const next = new Int32Array(points.length);
	for (let index = 0, last = -1; index < points.length; index += 1) {
		if (values[index] !== undefined) {
			last = index;
		}
		previous[index] = last;
	}
	for (let index = points.length - 1, last = -1; index >= 0; index -= 1) {
		if (values[index] !== undefined) {
			last = index;
		}
		next[index] = last;
	}
	const fitted: ExtendedFloat[] = [];
	const counts = {
		empty: 0,
		filled: 0,
		betweenReadings: 0,
		heldStart: 0,
		heldEnd: 0,
	};
	let leading = true;
	for (const { lo, hi, at } of slots) {
		const inFile = finer === "timestep" ? pointTimes[lo] === at : hi > lo;
		const own =
			finer === "timestep"
				? inFile
					? values[lo]
					: undefined
				: meanOf(values, lo, hi);
		const before = lo > 0 ? (previous[lo - 1] as number) : -1;
		const after = lo < points.length ? (next[lo] as number) : -1;
		const low = values[before];
		const high = values[after];
		const kind =
			own !== undefined
				? "own"
				: low === undefined
					? "start"
					: high === undefined
						? "end"
						: "between";
		if (own !== undefined) {
			fitted.push(asValue(own));
		} else if (low === undefined || high === undefined || between === "hold") {
			fitted.push(asValue((low ?? high) as number));
		} else {
			const from = pointTimes[before] as number;
			const to = pointTimes[after] as number;
			fitted.push(asValue(lineAt(low, high, at - from, to - from)));
		}
		leading &&= kind === "start";
		counts.heldStart += leading ? 1 : 0;
		counts.heldEnd = kind === "end" ? counts.heldEnd + 1 : 0;
		counts.betweenReadings += kind === "between" ? 1 : 0;
		counts.filled += kind === "own" ? 0 : 1;
		counts.empty += kind !== "own" && inFile ? 1 : 0;
	}
	return {
		column,
		header,
		values: fitted,
		pointValues: Float64Array.from(values, (value) =>
			value === undefined || !Number.isFinite(value) ? Number.NaN : value,
		),
		...counts,
	};
}

// A sum of finite readings can pass a double's range where their mean does not.
function meanOf(
	values: readonly (number | undefined)[],
	lo: number,
	hi: number,
): number | undefined {
	let sum = 0;
	let count = 0;
	for (let index = lo; index < hi; index += 1) {
		const value = values[index];
		if (value !== undefined) {
			sum += value;
			count += 1;
		}
	}
	if (count === 0 || Number.isFinite(sum)) {
		return count === 0 ? undefined : sum / count;
	}
	let scaled = 0;
	for (let index = lo; index < hi; index += 1) {
		const value = values[index];
		if (value !== undefined) {
			scaled += value / count;
		}
	}
	return scaled;
}

// The plain line can pass a double's range between finite readings, through `high - low`
// or its product with `elapsed`; those are blended by weight instead. From an infinite
// reading the line would hold `inf - inf`, NaN, so that reading is held.
function lineAt(
	low: number,
	high: number,
	elapsed: number,
	span: number,
): number {
	if (isInfinite(low)) {
		return low;
	}
	const line = low + ((high - low) * elapsed) / span;
	if (
		Number.isFinite(line) ||
		!Number.isFinite(low) ||
		!Number.isFinite(high)
	) {
		return line;
	}
	const weight = elapsed / span;
	return low * (1 - weight) + high * weight;
}

function isInfinite(value: number): boolean {
	return !Number.isFinite(value) && !Number.isNaN(value);
}

/**
 * Reads the time column once and fits each value column to `axis`, under the header
 * `tableHeaders` finds. A file problem refuses the whole fit; a column problem refuses
 * that column only.
 */
export function fitTable(
	table: CsvTable,
	{ time, values }: FitColumns,
	axis: TimeAxis,
	choices: FitChoices,
	source?: string,
): FitRead {
	const headers = tableHeaders(table, axis);
	const body: Point[] = [];
	for (const { row, cells } of bodyRows(table, axis)) {
		const blank = values.every((column) => (cells[column] ?? "").trim() === "");
		if (cell(cells, time) === "") {
			if (!blank) {
				const shown = i18n.number(row);
				return { problem: t(i18n)`Row ${shown} has a value but no time.` };
			}
			continue;
		}
		body.push({ row, cells });
	}
	if (body.length === 0) {
		return {
			problem:
				source === undefined
					? t(i18n)`The file holds no times.`
					: t(i18n)`The source network holds no times.`,
		};
	}
	// Another network's labels are its own, not a spreadsheet's, so they are read as ISO.
	const dateOrder =
		source === undefined ? readDateOrder(body, time) : { order: undefined };
	let layout: Layout | { problem: string };
	if (axis.kind === "dated") {
		layout =
			"problem" in dateOrder
				? dateOrder
				: datedLayout(body, time, axis, choices, dateOrder.order, source);
	} else if ("problem" in dateOrder) {
		// A network's labels may themselves look like dates in both orders.
		const labels = new Set(axis.labels);
		layout = body.every(({ cells }) => {
			const label = cell(cells, time);
			return !LOCALE.test(label) || labels.has(label);
		})
			? labelLayout(body, time, axis, undefined)
			: dateOrder;
	} else {
		layout = labelLayout(body, time, axis, dateOrder.order);
	}
	if ("problem" in layout) {
		return layout;
	}
	if (layout.points.length === 0) {
		return {
			problem:
				source === undefined
					? t(i18n)`No row of the file is on the network's timesteps.`
					: t(
							i18n,
						)`No row of the source network is on the network's timesteps.`,
		};
	}
	const finer =
		layout.file.kind === "dated" && layout.file.finer ? choices.finer : "mean";
	const columns = values.map((column) =>
		fitColumn(
			layout,
			column,
			headers?.[column] || undefined,
			table.delimiter,
			choices.between,
			finer,
		),
	);
	return {
		axis,
		file: layout.file,
		choices,
		source,
		rows: body.length,
		headers,
		pointXs: layout.pointXs,
		offers: {
			years: layout.file.kind === "dated" && layout.file.yearsDiffer,
			finer: layout.file.kind === "dated" && layout.file.finer,
			between: columns.some(
				(column) => "filled" in column && column.betweenReadings > 0,
			),
		},
		columns,
	};
}

/**
 * One series, whose own labels are its times, fitted to `axis` as a file of one column.
 * `source` names the network it came from, which a refusal then blames in place of a file.
 */
export function fitSeries(
	labels: readonly string[],
	values: readonly ExtendedFloat[],
	axis: TimeAxis,
	choices: FitChoices,
	source: string,
): FitRead {
	const table: CsvTable = {
		delimiter: ",",
		columns: 2,
		rows: labels.map((label, index) => ({
			row: index + 1,
			cells: [guardFormula(label), String(values[index])],
		})),
	};
	return fitTable(table, { time: 0, values: [1] }, axis, choices, source);
}

function day(at: number): string {
	return i18n.date(new Date(at), {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});
}

const NAMED_TIMES = 3;

// A step under a minute needs seconds to tell two listed times apart, and under a second
// their fractions. A file of one time has no step, so its time shows what it holds.
function minute(at: number, fileStep = 60_000): string {
	const step =
		fileStep > 0
			? fileStep
			: at % 1000 !== 0
				? 1
				: at % 60_000 !== 0
					? 1000
					: 60_000;
	const time = i18n.date(new Date(at), {
		hour: "2-digit",
		minute: "2-digit",
		...(step < 60_000 && { second: "2-digit" }),
		...(step < 1000 && { fractionalSecondDigits: 3 }),
		hourCycle: "h23",
		timeZone: "UTC",
	});
	const date = day(at);
	return t(i18n)({
		message: `${date} ${time}`,
		context: "a date, then a time of day",
	});
}

function listed<T>(
	items: readonly T[],
	show: (item: T) => string,
	total = items.length,
): string {
	const named = items.slice(0, NAMED_TIMES).map(show);
	const list = andList(named);
	const more = i18n.number(total - named.length);
	return total > named.length
		? t(i18n)({
				message: `${list} and ${more} more`,
				context: "a list cut short",
			})
		: list;
}

export function resolution(step: number): string {
	if (step <= 0) {
		return t(i18n)`one time`;
	}
	if (step % DAY === 0) {
		const days = step / DAY;
		return days === 1
			? t(i18n)`daily`
			: days === 7
				? t(i18n)`weekly`
				: plural(days, { one: "every # day", other: "every # days" });
	}
	if (step % HOUR === 0) {
		const hours = i18n.number(step / HOUR);
		return step === HOUR ? t(i18n)`hourly` : t(i18n)`${hours}-hourly`;
	}
	if (step % 60_000 === 0) {
		const minutes = i18n.number(step / 60_000);
		return t(i18n)`${minutes}-minute`;
	}
	const seconds = step / 1000;
	return plural(seconds, {
		one: "every # second",
		other: "every # seconds",
	});
}

/** The file's resolution and span on a dated fit, its row count on a labelled one. */
export function fileSpan(fit: Fit): string {
	const { file } = fit;
	if (file.kind !== "dated") {
		const rows = fit.rows;
		return plural(rows, { one: "# row", other: "# rows" });
	}
	const [step, start, end] = [
		resolution(file.step),
		day(file.start),
		day(file.end),
	];
	return t(i18n)`${step}, ${start} to ${end}`;
}

export function axisSpan(axis: TimeAxis): string {
	const count = axis.labels.length;
	if (axis.kind === "labels") {
		return plural(count, {
			one: "# timestep, matched by label",
			other: "# timesteps, matched by label",
		});
	}
	const [step, start, end] = [
		resolution(axis.step),
		day(axis.times[0] as number),
		day(axis.times.at(-1) as number),
	];
	return plural(count, {
		one: `${step}, ${start} to ${end} · # timestep`,
		other: `${step}, ${start} to ${end} · # timesteps`,
	});
}

/**
 * True where every timestep takes the source's own value at it: nothing converted,
 * matched, filled, held, merged or left out.
 */
export function isExactFit(fit: Fit, column: FittedColumn): boolean {
	const { file } = fit;
	const untouched =
		column.filled === 0 &&
		column.empty === 0 &&
		column.heldStart === 0 &&
		column.heldEnd === 0 &&
		file.repeated.length === 0;
	if (file.kind === "labels") {
		return untouched && file.offAxis === 0;
	}
	return (
		untouched &&
		file.zones.length === 0 &&
		!file.yearsDiffer &&
		file.fromFebruary28.length === 0 &&
		file.leftOutLeapDays.length === 0 &&
		file.missingCount === 0 &&
		!file.finer &&
		file.outside === 0 &&
		file.offGrid === 0
	);
}

const inYear = (year: number) => i18n.number(year, { useGrouping: false });

/**
 * The fit's notes in plain sentences, in the order the dialog shows them. With a
 * `column` they include what its own gaps and ends needed; without one, only what holds
 * for the whole file.
 */
export function fitSummary(fit: Fit, column?: FittedColumn): string[] {
	const { file, choices } = fit;
	const stamp = (at: number) =>
		minute(at, file.kind === "dated" ? file.step : 60_000);
	const ofFile = fit.source === undefined;
	const say = (forFile: string, forNetwork: string) =>
		ofFile ? forFile : forNetwork;
	const notes: string[] = [];
	const filled =
		column === undefined
			? fit.columns.some((read) => "filled" in read && read.filled > 0)
			: column.filled > 0;
	if (file.kind === "dated") {
		const [moreRepeated, missing, outside] = [
			file.repeated.length - 3,
			file.missingCount,
			file.outside,
		];
		if (file.dateOrder !== undefined) {
			notes.push(
				file.dateOrder === "day"
					? t(i18n)`Dates are read as day/month/year.`
					: t(i18n)`Dates are read as month/day/year.`,
			);
		}
		if (file.zones.length > 0) {
			const zones = listed(file.zones, (zone) => `UTC${zone}`);
			notes.push(t(i18n)`Times are converted from ${zones}.`);
		}
		if (file.yearsDiffer && choices.years === "calendar") {
			const [fileYear, axisYear] = [
				inYear(file.fileYear),
				inYear(file.axisYear),
			];
			notes.push(
				say(
					t(
						i18n,
					)`The file's ${fileYear} is matched to ${axisYear} by month, day and hour.`,
					t(
						i18n,
					)`The source network's ${fileYear} is matched to ${axisYear} by month, day and hour.`,
				),
			);
		}
		if (file.yearsDiffer && choices.years === "position") {
			const start = stamp(file.start);
			notes.push(
				say(
					t(
						i18n,
					)`The file's first time, ${start}, is matched to the network's first, keeping the time between them.`,
					t(
						i18n,
					)`The source network's first time, ${start}, is matched to the network's first, keeping the time between them.`,
				),
			);
		}
		for (const leap of file.fromFebruary28) {
			const year = inYear(leap);
			notes.push(
				say(
					t(i18n)`29 Feb ${year} takes the file's 28 February values.`,
					t(
						i18n,
					)`29 Feb ${year} takes the source network's 28 February values.`,
				),
			);
		}
		for (const leap of file.leftOutLeapDays) {
			const year = inYear(leap);
			const shifted = inYear(leap - file.fileYear + file.axisYear);
			notes.push(
				say(
					t(
						i18n,
					)`The file's 29 Feb ${year} is left out, since ${shifted} has no 29 February.`,
					t(
						i18n,
					)`The source network's 29 Feb ${year} is left out, since ${shifted} has no 29 February.`,
				),
			);
		}
		for (const at of file.repeated.slice(0, 3)) {
			const time = stamp(at);
			notes.push(t(i18n)`${time} appears twice, so its first value is kept.`);
		}
		if (file.repeated.length > 3) {
			notes.push(
				plural(moreRepeated, {
					one: "# more time appears twice, so its first value is kept.",
					other: "# more times appear twice, so their first values are kept.",
				}),
			);
		}
		if (file.missingCount > 0) {
			const times = listed(file.missing, stamp, file.missingCount);
			const missingFilled = filled && file.missingInAxis > 0;
			notes.push(
				say(
					missingFilled
						? plural(missing, {
								1: `${times} is missing from the file, so it is filled the same way.`,
								other: `${times} are missing from the file, so they are filled the same way.`,
							})
						: plural(missing, {
								1: `${times} is missing from the file.`,
								other: `${times} are missing from the file.`,
							}),
					missingFilled
						? plural(missing, {
								1: `${times} is missing from the source network, so it is filled the same way.`,
								other: `${times} are missing from the source network, so they are filled the same way.`,
							})
						: plural(missing, {
								1: `${times} is missing from the source network.`,
								other: `${times} are missing from the source network.`,
							}),
				),
			);
		}
		if (file.finer) {
			notes.push(
				choices.finer === "timestep"
					? say(
							t(i18n)`Each timestep takes the file's value at its start.`,
							t(
								i18n,
							)`Each timestep takes the source network's value at its start.`,
						)
					: say(
							t(
								i18n,
							)`Each timestep takes the mean of the file's values within it.`,
							t(
								i18n,
							)`Each timestep takes the mean of the source network's values within it.`,
						),
			);
		}
		if (file.outside > 0) {
			notes.push(
				say(
					plural(outside, {
						one: "# time of the file falls outside the network's timesteps.",
						other: "# times of the file fall outside the network's timesteps.",
					}),
					plural(outside, {
						one: "# time of the source network falls outside the network's timesteps.",
						other:
							"# times of the source network fall outside the network's timesteps.",
					}),
				),
			);
		}
		if (column !== undefined && column.heldStart > 0) {
			const [start, held] = [stamp(file.start), column.heldStart];
			notes.push(
				say(
					plural(held, {
						1: `The file starts at ${start}, so the first timestep holds its first value.`,
						one: `The file starts at ${start}, so the first # timestep holds its first value.`,
						other: `The file starts at ${start}, so the first # timesteps hold its first value.`,
					}),
					plural(held, {
						1: `The source network starts at ${start}, so the first timestep holds its first value.`,
						one: `The source network starts at ${start}, so the first # timestep holds its first value.`,
						other: `The source network starts at ${start}, so the first # timesteps hold its first value.`,
					}),
				),
			);
		}
		if (column !== undefined && column.heldEnd > 0) {
			const [end, held] = [stamp(file.end), column.heldEnd];
			notes.push(
				say(
					plural(held, {
						1: `The file ends at ${end}, so the last timestep holds its last value.`,
						one: `The file ends at ${end}, so the last # timestep holds its last value.`,
						other: `The file ends at ${end}, so the last # timesteps hold its last value.`,
					}),
					plural(held, {
						1: `The source network ends at ${end}, so the last timestep holds its last value.`,
						one: `The source network ends at ${end}, so the last # timestep holds its last value.`,
						other: `The source network ends at ${end}, so the last # timesteps hold its last value.`,
					}),
				),
			);
		}
	} else {
		if (file.offAxis > 0) {
			const offAxis = file.offAxis;
			notes.push(
				plural(offAxis, {
					one: "# row is not on the network's timesteps, so it is left out.",
					other:
						"# rows are not on the network's timesteps, so they are left out.",
				}),
			);
		}
		if (file.repeated.length > 0) {
			const repeated = listed(file.repeated, String);
			const repeatedCount = file.repeated.length;
			notes.push(
				plural(repeatedCount, {
					1: `${repeated} appears twice, so the first value is kept.`,
					other: `${repeated} appear twice, so the first value is kept.`,
				}),
			);
		}
		const gaps = column === undefined ? 0 : column.filled - column.empty;
		if (gaps > 0) {
			notes.push(
				say(
					plural(gaps, {
						one: "# timestep has no row in the file, so it is filled the same way.",
						other:
							"# timesteps have no row in the file, so they are filled the same way.",
					}),
					plural(gaps, {
						one: "# timestep has no row in the source network, so it is filled the same way.",
						other:
							"# timesteps have no row in the source network, so they are filled the same way.",
					}),
				),
			);
		}
	}
	if (column !== undefined && column.empty > 0) {
		const empty = column.empty;
		notes.push(
			say(
				plural(empty, {
					one: "# timestep has an empty value in the file, so it is filled the same way.",
					other:
						"# timesteps have empty values in the file, so they are filled the same way.",
				}),
				plural(empty, {
					one: "# timestep has an empty value in the source network, so it is filled the same way.",
					other:
						"# timesteps have empty values in the source network, so they are filled the same way.",
				}),
			),
		);
	}
	if (!filled && !(file.kind === "dated" && file.finer)) {
		notes.push(
			file.kind === "dated" &&
				fit.axis.kind === "dated" &&
				file.step === fit.axis.step
				? t(i18n)`Same resolution, so nothing is filled.`
				: t(i18n)`No timestep needs filling.`,
		);
	}
	return notes;
}
