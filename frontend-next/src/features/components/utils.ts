import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import {
	type ComponentBody,
	type ComponentOutputs,
	type ComponentTypeDescription,
	type ComponentTypeSummary,
	type FieldDescription,
	type Network,
	ParameterGroup,
	type TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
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
	const under = (parent: string | null) =>
		declared
			.filter((type) =>
				parent === null
					? type.display.parent === null || !tokens.has(type.display.parent)
					: type.display.parent === parent,
			)
			.sort(byRank);
	const withDescendants = (
		type: ComponentTypeSummary,
	): ComponentTypeSummary[] => [
		type,
		...under(type.url_token).flatMap(withDescendants),
	];
	return under(null).flatMap(withDescendants);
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
	const parentOf = new Map(
		ordered.map(({ url_token, display }) => [url_token, display.parent]),
	);
	for (const token of [...listed]) {
		let parent = parentOf.get(token);
		while (parent && !listed.has(parent)) {
			listed.add(parent);
			parent = parentOf.get(parent);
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

// Ranked and required fields, a field a row sets, one a series holds, and the
// unit-commitment inputs where a row is committable. `frontend/` reads the same stored
// choice, so its defaults must match these.
export function defaultColumns(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries,
): Set<string> {
	const committable = rows.some((row) => row.committable === true);
	return new Set(
		fields
			.filter(
				(each) =>
					each.default_rank !== null ||
					each.required === true ||
					Object.hasOwn(series, each.name) ||
					rows.some((row) => isSet(row, each.name)) ||
					(committable && each.group === ParameterGroup.unit_commitment),
			)
			.map((each) => each.name),
	);
}

// The `only` values of a search as typed: a link writes a value the router would read
// as a number or a boolean in quotes, and a hand-typed one has none, so `1e3` stays
// `1e3` rather than becoming 1000. Under a base path the router rewrites the URL as it
// mounts, writing several values as one JSON array, so a lone array is expanded; one
// among several is a literal name.
export function readOnlyNames(searchStr: string): string[] {
	const given = new URLSearchParams(searchStr).getAll("only");
	return given.flatMap((raw) => {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed === "string") return [parsed];
			if (Array.isArray(parsed) && given.length === 1) {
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
			let lengths = series[attribute];
			if (lengths === undefined) {
				lengths = Object.create(null) as Record<string, number>;
				series[attribute] = lengths;
			}
			lengths[name] = length;
		}
	}
	return { values, series };
}

export function outputKeysOf(outputs: ComponentOutputs | undefined): string[] {
	const keys = new Set<string>();
	for (const held of [
		...Object.values(outputs?.values ?? {}),
		...Object.values(outputs?.series ?? {}),
	]) {
		for (const key of Object.keys(held)) keys.add(key);
	}
	return [...keys];
}

// The input an output sits beside: for a member of an output family, the member of
// its paired input's family held for the same label when `inputs` has it, else the
// paired input itself, which `fallback` marks.
function pairOf(
	description: ComponentTypeDescription,
	output: FieldDescription,
	inputs: ReadonlySet<string>,
): { input: string; fallback: boolean } | null {
	const paired = output.paired_input;
	if (paired === null) return null;
	if (description.fields.some((each) => each.name === output.name))
		return { input: paired, fallback: false };
	const family = description.port_families.find(
		(each) => !each.input && new RegExp(each.pattern).test(output.name),
	);
	const pairedFamily = description.port_families.find(
		(each) => each.input && each.base === paired,
	);
	const member =
		family === undefined || pairedFamily === undefined
			? undefined
			: pairedFamily.name + memberSuffix(family.name, output.name);
	return member !== undefined && inputs.has(member)
		? { input: member, fallback: false }
		: { input: paired, fallback: true };
}

// `inputs` from `gridFields` with the type's outputs among them: each output, then the
// members of its port family that `keys` names, straight after the input it pairs
// with, or after that input's whole family where a member found no input member of its
// label; an output with no such input last in its group.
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
			...keys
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
	const straight = new Map<string, FieldDescription[]>();
	const afterFamily = new Map<string, FieldDescription[]>();
	const loose: FieldDescription[] = [];
	for (const each of outputs.flatMap(runOf)) {
		const pair = pairOf(description, each, named);
		if (pair === null || !named.has(pair.input)) {
			loose.push(each);
			continue;
		}
		const beside = pair.fallback ? afterFamily : straight;
		beside.set(pair.input, [...(beside.get(pair.input) ?? []), each]);
	}
	const families = description.port_families.map((family) => ({
		pattern: new RegExp(family.pattern),
		base: family.base,
	}));
	const owner = (each: FieldDescription) =>
		description.fields.some((one) => one.name === each.name)
			? each.name
			: (families.find(({ pattern }) => pattern.test(each.name))?.base ?? "");
	const placed = inputs.flatMap((each, index) => {
		const next = inputs[index + 1];
		const ends = next === undefined || owner(next) !== owner(each);
		return [
			each,
			...(straight.get(each.name) ?? []),
			...(ends ? (afterFamily.get(owner(each)) ?? []) : []),
		];
	});
	for (const each of loose) {
		const last = placed.map((one) => one.group).lastIndexOf(each.group);
		placed.splice(last < 0 ? placed.length : last + 1, 0, each);
	}
	return placed;
}

// The ranked outputs; where the type ranks none, each one whose input among `fields`
// it pairs with is in `inputs`.
export function defaultOutputs(
	description: ComponentTypeDescription,
	fields: readonly FieldDescription[],
	inputs: ReadonlySet<string>,
): string[] {
	const outputs = fields.filter((each) => each.is_output);
	const ranked = outputs.filter((each) => each.default_rank !== null);
	const held = new Set(
		fields.filter((each) => !each.is_output).map((each) => each.name),
	);
	return (
		ranked.length > 0
			? ranked
			: outputs.filter((each) => {
					const pair = pairOf(description, each, held);
					return pair !== null && inputs.has(pair.input);
				})
	).map((each) => each.name);
}
