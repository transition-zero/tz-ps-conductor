import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import {
	type ComponentBody,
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
	child: boolean;
}

export interface TypeListSection {
	slug: TypeSection;
	types: ListedType[];
}

// Sections by rank, types by rank, each type with a parent straight after it.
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

// `shown` is listed whatever its visibility, so the open type is always in the list.
export function typeSections(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): { sections: TypeListSection[]; hides: boolean } {
	const ordered = inListOrder(declared);
	const listed = ordered.filter(
		(type) => all || type.url_token === shown || isListed(type, counts),
	);
	const sections: TypeListSection[] = [];
	for (const { url_token, display } of listed) {
		const entry = {
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
			child: display.parent !== null,
		};
		const last = sections.at(-1);
		if (last?.slug === display.section.slug) last.types.push(entry);
		else sections.push({ slug: display.section.slug, types: [entry] });
	}
	return {
		sections,
		hides: ordered.some((type) => !isListed(type, counts)),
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

// What a Components route cannot draw without: the network, at `version` when given,
// and its framework's types.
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
// family's base. A group's fields stay together so its band is one: the groups in the
// order of their best-ranked field, then as the contract lists them; within a group,
// ranked fields by rank, then the rest as declared.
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
	const best = (group: ParameterGroup | null) =>
		Math.min(...inputs.filter((each) => each.group === group).map(rank));
	const groups = GROUP_ORDER.filter((group) =>
		inputs.some((each) => each.group === group),
	).sort(
		(a, b) =>
			best(a) - best(b) || GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b),
	);
	return groups.flatMap((group) =>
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
					series[each.name] !== undefined ||
					rows.some((row) => isSet(row, each.name)),
			)
			.map((each) => each.name),
	);
}

// The `only` values of a search as typed: a link writes a value the router would read
// as a number or a boolean in quotes, and a hand-typed one has none, so `1e3` stays
// `1e3` rather than becoming 1000.
export function readOnlyNames(searchStr: string): string[] {
	return new URLSearchParams(searchStr).getAll("only").map((raw) => {
		try {
			const parsed: unknown = JSON.parse(raw);
			return typeof parsed === "string" ? parsed : raw;
		} catch {
			return raw;
		}
	});
}

// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
export function singular(componentType: string): string {
	return componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();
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
