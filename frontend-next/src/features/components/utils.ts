import { t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import {
	type ComponentBody,
	type ComponentOutputs,
	type ComponentTypeDescription,
	type ComponentTypeSummary,
	type FieldDescription,
	type FieldReference,
	type Network,
	ParameterGroup,
	type TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { CellRange } from "@/components/data-grid";
import { type DraftRow, sameValue } from "@/features/drafts/draft";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { isApiNotFound } from "@/lib/errors";

export interface ListedType {
	token: string;
	glyph: string;
	count: number;
	advanced: boolean;
	children: ListedType[];
}

export interface TypeListSection {
	slug: TypeSection;
	types: ListedType[];
}

function inListOrder(
	declared: readonly ComponentTypeSummary[],
): ComponentTypeSummary[] {
	const byRank = (a: ComponentTypeSummary, b: ComponentTypeSummary) =>
		a.display.section.rank - b.display.section.rank ||
		a.display.rank - b.display.rank;
	const tokens = new Set(declared.map((type) => type.url_token));
	const childOf = (type: ComponentTypeSummary, parent: string) =>
		type.display.parent === parent;
	return [...declared]
		.filter(({ display: { parent } }) => parent === null || !tokens.has(parent))
		.sort(byRank)
		.flatMap((type) => [
			type,
			...declared.filter((each) => childOf(each, type.url_token)).sort(byRank),
		]);
}

function isListed(
	{ url_token, display: { visibility } }: ComponentTypeSummary,
	counts: Readonly<Record<string, number>>,
) {
	return (
		visibility === "always" ||
		(visibility === "when_present" && (counts[url_token] ?? 0) > 0)
	);
}

function listedTokens(
	ordered: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): Set<string> {
	const listed = new Set(
		ordered
			.filter(
				(type) => all || type.url_token === shown || isListed(type, counts),
			)
			.map(({ url_token }) => url_token),
	);
	for (const { url_token, display } of ordered) {
		if (listed.has(url_token) && display.parent !== null) {
			listed.add(display.parent);
		}
	}
	return listed;
}

// `shown` is listed whatever its visibility, so the open type is always in the list,
// and a listed standard-type table brings its parent.
export function typeSections(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): { sections: TypeListSection[]; hides: boolean } {
	const ordered = inListOrder(declared);
	const listed = listedTokens(ordered, counts, { all, shown });
	const unfolded = listedTokens(ordered, counts, { all: false, shown });
	const entries = new Map<string, ListedType>();
	const sections: TypeListSection[] = [];
	for (const { url_token, display } of ordered) {
		if (!listed.has(url_token)) continue;
		const entry: ListedType = {
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
			advanced: !unfolded.has(url_token),
			children: [],
		};
		entries.set(url_token, entry);
		const parent =
			display.parent === null ? undefined : entries.get(display.parent);
		const last = sections.at(-1);
		if (parent) parent.children.push(entry);
		else if (last?.slug === display.section.slug) last.types.push(entry);
		else sections.push({ slug: display.section.slug, types: [entry] });
	}
	return {
		sections,
		hides: ordered.some(({ url_token }) => !unfolded.has(url_token)),
	};
}

// The first type the network holds, else the first one listed.
export function firstType(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
): string | undefined {
	const ordered = inListOrder(declared);
	return (
		ordered.find(({ url_token }) => (counts[url_token] ?? 0) > 0) ??
		ordered.find((type) => isListed(type, counts)) ??
		ordered[0]
	)?.url_token;
}

export async function loadComponentTypes(
	queryClient: QueryClient,
	project: string,
	name: string,
	version?: string,
): Promise<{ network: Network; types: ComponentTypeSummary[] }> {
	try {
		const network = await queryClient.query({
			...networkOverviewQueryOptions(project, name, version),
			staleTime: "static",
		});
		const { items } = await queryClient.query({
			...getListFrameworkComponentTypesQueryOptions(network.framework),
			staleTime: "static",
		});
		return { network, types: items };
	} catch (error) {
		if (isApiNotFound(error)) throw notFound();

		throw error;
	}
}

// attribute -> component name -> how many steps its series holds
export type TypeSeries = Readonly<
	Record<string, Readonly<Record<string, number>>>
>;

const isPortNumber = (suffix: string) => /^\d+$/.test(suffix);

// A member's suffix is what follows the family name: PyPSA's port number (`2` in
// `bus2`) or Calliope's dimensions (`[costs=monetary]`).
function memberSuffix(familyName: string, key: string): string {
	return key.startsWith(familyName) ? key.slice(familyName.length) : key;
}

function memberField(
	base: FieldDescription,
	key: string,
	suffix: string,
): FieldDescription {
	return {
		...base,
		name: key,
		display_name:
			isPortNumber(suffix) && /\d+$/.test(base.display_name)
				? base.display_name.replace(/\d+$/, suffix)
				: `${base.display_name} ${suffix}`,
		// The base's text names the base's port, as `bus1`'s calls it the first bus.
		description: undefined,
		required: false,
		default_rank: null,
	};
}

// Port numbers in number order, so `bus10` follows `bus3`; anything else in
// code-point order, as the API lists components.
function compareSuffixes(a: string, b: string): number {
	if (isPortNumber(a) && isPortNumber(b)) return Number(a) - Number(b);
	return a < b ? -1 : a > b ? 1 : 0;
}

const GROUP_ORDER: readonly (ParameterGroup | null)[] = [
	...Object.values(ParameterGroup),
	null,
];

// The type's input fields, each port-family member a row or `series` holds after its
// family's base: the groups in the design's order, and within a group ranked fields by
// rank, then the rest as declared.
export function gridFields(
	description: ComponentTypeDescription,
	rows: readonly ComponentBody[],
	series: TypeSeries,
): FieldDescription[] {
	const keys = new Set([
		...rows.flatMap((row) => Object.keys(row)),
		...Object.keys(series),
	]);
	const inputs = description.fields.filter((each) => !each.is_output);
	const members = new Map<string, FieldDescription[]>();
	for (const family of description.port_families) {
		const base = inputs.find((each) => each.name === family.base);
		if (!family.input || base === undefined) continue;
		const pattern = new RegExp(family.pattern);
		members.set(
			family.base,
			[...keys]
				.filter((key) => pattern.test(key))
				.map((key) => ({ key, suffix: memberSuffix(family.name, key) }))
				.sort((a, b) => compareSuffixes(a.suffix, b.suffix))
				.map(({ key, suffix }) => ({
					...memberField(base, key, suffix),
					references: family.references,
				})),
		);
	}
	const rank = (each: FieldDescription) =>
		each.default_rank ?? Number.POSITIVE_INFINITY;
	return GROUP_ORDER.flatMap((group) =>
		inputs
			.filter((each) => each.group === group)
			.sort((a, b) => rank(a) - rank(b))
			.flatMap((each) => [each, ...(members.get(each.name) ?? [])]),
	);
}

export const isSet = (row: ComponentBody, key: string) =>
	row[key] !== undefined && row[key] !== null;

// Ranked and required fields, a field a row sets, and one a series holds.
export function defaultColumns(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries,
): Set<string> {
	return new Set(
		fields
			.filter(
				(each) =>
					each.default_rank !== null ||
					each.required === true ||
					Object.hasOwn(series, each.name) ||
					rows.some((row) => isSet(row, each.name)),
			)
			.map((each) => each.name),
	);
}

// The `only` values of a search as typed: a link writes a value the router would read
// as a number or a boolean in quotes, and a hand-typed one has none, so `1e3` stays
// `1e3` rather than becoming 1000. Under a base path the router rewrites the URL as it
// mounts, writing several values as one JSON array.
export function readOnlyNames(searchStr: string): string[] {
	return new URLSearchParams(searchStr).getAll("only").flatMap((raw) => {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed === "string") return [parsed];
			if (Array.isArray(parsed)) {
				return parsed.map((each) =>
					typeof each === "string" ? each : JSON.stringify(each),
				);
			}
			return [raw];
		} catch {
			return [raw];
		}
	});
}

// Own properties only, so a component named `constructor` holds no series.
export function stepsOf(
	series: TypeSeries,
	field: string,
	name: string,
): number | undefined {
	const held = Object.hasOwn(series, field) ? series[field] : undefined;
	return held !== undefined && Object.hasOwn(held, name)
		? held[name]
		: undefined;
}

// `fields` as the contract lists the type's attributes, a family member after its base.
export function inDeclaredOrder(
	description: ComponentTypeDescription,
	fields: readonly FieldDescription[],
): FieldDescription[] {
	const families = description.port_families.map((family) => ({
		pattern: new RegExp(family.pattern),
		base: family.base,
	}));
	const place = (each: FieldDescription) => {
		const named = description.fields.findIndex((one) => one.name === each.name);
		if (named >= 0) return named;
		const family = families.find(({ pattern }) => pattern.test(each.name));
		return (
			description.fields.findIndex((one) => one.name === family?.base) + 0.5
		);
	};
	return [...fields].sort((a, b) => place(a) - place(b));
}

// component name -> attribute -> value
export type OutputValues = Readonly<
	Record<string, Readonly<Record<string, number>>>
>;

// The outputs by component then attribute, and the lengths of the longer ones by
// attribute then component, leaving out the components in `skip`.
export function outputsBeside(
	outputs: ComponentOutputs | undefined,
	skip: ReadonlySet<string>,
): { values: OutputValues; series: TypeSeries } {
	const values: Record<string, Record<string, number>> = {};
	for (const [name, held] of Object.entries(outputs?.values ?? {})) {
		if (!skip.has(name)) values[name] = held;
	}
	const series: Record<string, Record<string, number>> = {};
	for (const [name, held] of Object.entries(outputs?.series ?? {})) {
		if (skip.has(name)) continue;
		for (const [attribute, length] of Object.entries(held)) {
			series[attribute] = { ...series[attribute], [name]: length };
		}
	}
	return { values, series };
}

export function outputKeysOf(outputs: ComponentOutputs | undefined): string[] {
	return [
		...Object.values(outputs?.values ?? {}).flatMap(Object.keys),
		...Object.values(outputs?.series ?? {}).flatMap(Object.keys),
	];
}

// `inputs` from `gridFields` with the type's outputs among them: each output, then the
// members of its port family that `keys` names, straight after the input it pairs
// with and that input's members; an output with no such input last in its group.
export function withOutputs(
	description: ComponentTypeDescription,
	inputs: readonly FieldDescription[],
	keys: readonly string[],
): FieldDescription[] {
	const rank = (each: FieldDescription) =>
		each.default_rank ?? Number.POSITIVE_INFINITY;
	const outputs = description.fields
		.filter((each) => each.is_output)
		.sort((a, b) => rank(a) - rank(b));
	const runOf = (output: FieldDescription) => {
		const family = description.port_families.find(
			(each) => !each.input && each.base === output.name,
		);
		if (family === undefined) return [output];
		const pattern = new RegExp(family.pattern);
		return [
			output,
			...[...new Set(keys)]
				.filter((key) => pattern.test(key))
				.map((key) => ({ key, suffix: memberSuffix(family.name, key) }))
				.sort((a, b) => compareSuffixes(a.suffix, b.suffix))
				.map(({ key, suffix }) => ({
					...memberField(output, key, suffix),
					references: family.references,
				})),
		];
	};
	const named = new Set(inputs.map((each) => each.name));
	const paired = new Map<string, FieldDescription[]>();
	const loose: FieldDescription[][] = [];
	for (const output of outputs) {
		const input = output.paired_input;
		if (input !== null && named.has(input)) {
			paired.set(input, [...(paired.get(input) ?? []), ...runOf(output)]);
		} else {
			loose.push(runOf(output));
		}
	}
	const families = description.port_families.map((family) => ({
		pattern: new RegExp(family.pattern),
		base: family.base,
	}));
	const owner = (each: FieldDescription) =>
		description.fields.some((one) => one.name === each.name)
			? each.name
			: families.find(({ pattern }) => pattern.test(each.name))?.base;
	const placed = inputs.flatMap((each, index) => {
		const next = inputs[index + 1];
		const ends = next === undefined || owner(next) !== owner(each);
		return ends ? [each, ...(paired.get(owner(each) ?? "") ?? [])] : [each];
	});
	for (const run of loose) {
		const group = run[0]?.group;
		const last = placed.map((each) => each.group).lastIndexOf(group ?? null);
		placed.splice(last < 0 ? placed.length : last + 1, 0, ...run);
	}
	return placed;
}

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

// Commas are read as thousands separators only where they group digits in threes.
const GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?$/;

// `Number` alone would also read hex, binary and octal.
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function withoutGrouping(text: string): string | undefined {
	if (!text.includes(",")) return text;
	return GROUPED.test(text) ? text.replaceAll(",", "") : undefined;
}

// A float takes "Infinity", "-Infinity" and "NaN" when its default is one of them,
// which is how the contract marks an ExtendedFloat.
function takesNonFinite(field: FieldDescription): boolean {
	return (
		field.value_type === "float" &&
		typeof field.default === "string" &&
		NON_FINITE.includes(field.default)
	);
}

// Text left empty resets the field to its default, which a required field refuses.
export function parseValue(
	field: FieldDescription,
	text: string,
): { value: unknown } | { error: string } {
	const trimmed = text.trim();
	if (trimmed === "") {
		const label = field.display_name;
		return field.required === true
			? { error: t`${label} is required.` }
			: { value: null };
	}
	switch (field.value_type) {
		case "bool": {
			const lower = trimmed.toLowerCase();
			return lower === "true" || lower === "false"
				? { value: lower === "true" }
				: { error: t`Enter true or false.` };
		}
		case "int": {
			const digits = withoutGrouping(trimmed);
			return digits !== undefined && /^[+-]?\d+$/.test(digits)
				? { value: Number(digits) }
				: { error: t`Enter a whole number.` };
		}
		case "float": {
			if (takesNonFinite(field) && NON_FINITE.includes(trimmed)) {
				return { value: trimmed };
			}
			const digits = withoutGrouping(trimmed);
			const number =
				digits !== undefined && DECIMAL.test(digits)
					? Number(digits)
					: Number.NaN;
			if (Number.isFinite(number)) return { value: number };
			return {
				error: takesNonFinite(field)
					? t`Enter a number, Infinity, -Infinity or NaN.`
					: t`Enter a number.`,
			};
		}
		default:
			return { value: trimmed };
	}
}

// The types a component reference may name, each with its url token; none for a
// reference of another kind or to a type the framework does not list.
export function referenceTargets(
	reference: FieldReference | null,
	tokens: ReadonlyMap<string, string>,
): { componentType: string; token: string }[] {
	if (reference?.kind !== "component") return [];
	return reference.component_types.flatMap((componentType) => {
		const token = tokens.get(componentType);
		return token === undefined ? [] : [{ componentType, token }];
	});
}

// `text` is parsed as a person typed it; `value` is written as it is.
export type GridCell = { rowId: string; colId: string } & (
	| { text: string }
	| { value: unknown }
);

const blank = (value: unknown) =>
	value === null ||
	value === undefined ||
	(typeof value === "string" && value.trim() === "");

export interface CellWrite {
	row: DraftRow;
	field: string;
	value: unknown;
}

export interface SkippedCells {
	key: string;
	reason: string;
	cells: number;
}

// What a cell holds that no text can replace.
function heldApart(
	row: DraftRow,
	field: FieldDescription,
	series: TypeSeries,
): string | undefined {
	const name = field.name;
	if (stepsOf(series, name, row.key) !== undefined)
		return t`${name} is a series`;
	const value = row.body[name];
	return typeof value === "object" && value !== null
		? t`${name} is a curve`
		: undefined;
}

// A name is never written, and is not listed. A deleted row is listed once. A cell
// the text leaves as it is is neither written nor listed.
export function planCells(
	cells: readonly GridCell[],
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
	checkboxesOnly = false,
): { writes: CellWrite[]; skipped: SkippedCells[] } {
	const rowsByKey = new Map(rows.map((row) => [row.key, row]));
	const fieldsByName = new Map(fields.map((each) => [each.name, each]));
	const writes: CellWrite[] = [];
	const skipped: SkippedCells[] = [];
	const deleted = new Map<string, SkippedCells>();
	for (const cell of cells) {
		const row = rowsByKey.get(cell.rowId);
		const field = fieldsByName.get(cell.colId);
		if (row === undefined || field === undefined || field.is_output) continue;
		const name = field.name;
		const skip = (reason: string) =>
			skipped.push({ key: row.key, reason, cells: 1 });
		const apart = heldApart(row, field, series);
		if (row.status === "deleted") {
			const listed = deleted.get(row.key);
			if (listed === undefined) {
				const entry = { key: row.key, reason: t`Deleted`, cells: 1 };
				deleted.set(row.key, entry);
				skipped.push(entry);
			} else {
				listed.cells++;
			}
		} else if (checkboxesOnly && !isTrueFalse(field)) {
			skip(t`${name} is not a checkbox`);
		} else if (apart !== undefined) {
			skip(apart);
		} else if (
			field.required === true &&
			blank("text" in cell ? cell.text : cell.value)
		) {
			skip(t`${name} is required`);
		} else {
			const parsed =
				"text" in cell
					? parseValue(field, cell.text)
					: { value: cell.value ?? null };
			if ("error" in parsed) skip(`${name}: ${parsed.error}`);
			else if (!sameValue(parsed.value, row.body[name] ?? null)) {
				writes.push({ row, field: name, value: parsed.value });
			}
		}
	}
	return { writes, skipped };
}

// Each column's top cell, written into the cells below it. A top cell that cannot be
// copied, in a deleted row or holding a series or a curve, is listed instead.
export function filledCells(
	{ rowIds, colIds }: { rowIds: readonly string[]; colIds: readonly string[] },
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
): { cells: GridCell[]; skipped: SkippedCells[] } {
	const [first, ...below] = rowIds;
	const source = rows.find((row) => row.key === first);
	const fieldsByName = new Map(fields.map((each) => [each.name, each]));
	const filled = colIds.flatMap((colId) => {
		const field = fieldsByName.get(colId);
		return field === undefined || field.is_output ? [] : [field];
	});
	if (source === undefined || below.length === 0) {
		return { cells: [], skipped: [] };
	}
	if (source.status === "deleted") {
		const cells = below.length * filled.length;
		return {
			cells: [],
			skipped:
				cells === 0 ? [] : [{ key: source.key, reason: t`Deleted`, cells }],
		};
	}
	const cells: GridCell[] = [];
	const skipped: SkippedCells[] = [];
	for (const field of filled) {
		const apart = heldApart(source, field, series);
		if (apart !== undefined) {
			skipped.push({ key: source.key, reason: apart, cells: below.length });
			continue;
		}
		const value = source.body[field.name];
		for (const rowId of below) cells.push({ rowId, colId: field.name, value });
	}
	return { cells, skipped };
}

export const isTrueFalse = (field: FieldDescription) =>
	field.value_type === "bool" && field.references === null;

// Whether Space on the range ticks it: unless every true/false cell it can change is
// ticked already.
export function spaceTicks(
	{ rowIds, colIds }: CellRange,
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
): boolean {
	const rowsByKey = new Map(rows.map((row) => [row.key, row]));
	const columns = fields.filter(
		(each) =>
			isTrueFalse(each) && !each.is_output && colIds.includes(each.name),
	);
	const changeable = rowIds.flatMap((rowId) => {
		const row = rowsByKey.get(rowId);
		if (row === undefined || row.status === "deleted") return [];
		return columns
			.filter((each) => heldApart(row, each, series) === undefined)
			.map((each) => ({ row, field: each }));
	});
	return !changeable.every(
		({ row, field }) =>
			(isSet(row.body, field.name) ? row.body[field.name] : field.default) ===
			true,
	);
}

// Every cell of the range, to plan with `checkboxesOnly`: all ticked or all unticked.
export function tickedCells(
	range: CellRange,
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
	mode: boolean | "toggle",
): GridCell[] {
	const ticked =
		mode === "toggle" ? spaceTicks(range, rows, fields, series) : mode;
	return range.rowIds.flatMap((rowId) =>
		range.colIds.map((colId) => ({ rowId, colId, value: ticked })),
	);
}

// Each cell of the range the draft changes.
export function revertedCells(
	{ rowIds, colIds }: CellRange,
	rows: readonly DraftRow[],
): { row: DraftRow; field: string }[] {
	const rowsByKey = new Map(rows.map((row) => [row.key, row]));
	return rowIds.flatMap((rowId) => {
		const row = rowsByKey.get(rowId);
		if (row?.status !== "updated") return [];
		return row.changed
			.filter((field) => colIds.includes(field))
			.map((field) => ({ row, field }));
	});
}
