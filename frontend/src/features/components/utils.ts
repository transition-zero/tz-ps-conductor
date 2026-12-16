import type { I18n } from "@lingui/core";
import { msg, plural, t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import {
	type ComponentBody,
	type ComponentOutputs,
	type ComponentTypeDescription,
	type ComponentTypeSummary,
	type FieldDescription,
	type FieldReference,
	type IncomingReference,
	type Network,
	ParameterGroup,
	type PortFamily,
	type SolveOptionChoice,
	type TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import type {
	CellRange,
	DataGridHandle,
	KeptEdit,
} from "@/components/data-grid";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	CUSTOM_CONSTRAINTS,
	GLOBAL_CONSTRAINTS,
} from "@/features/constraints/constants";
import { spansLines } from "@/features/constraints/constraint-fields";
import {
	type Attributes,
	type Draft,
	type DraftRow,
	deletedNamed,
	type EntryKey,
	fieldsNaming,
	type IncomingField,
	overlayRows,
	type ReferenceField,
	type RenameScope,
	sameValue,
	savedNeeded,
} from "@/features/drafts/draft";
import {
	changedSeries,
	fallbackOf,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import { shownValue } from "@/features/drafts/utils";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { unboundedAsNumber } from "@/lib/format-number";
import { queryAgainIfCancelled } from "@/lib/query-client";
import { toast } from "@/ui/toast";

export function componentRowsQueryOptions(
	project: string,
	name: string,
	type: string,
	version?: string,
) {
	return getListComponentsQueryOptions(project, name, type, {
		outputs: true,
		...(version === undefined ? {} : { version }),
	});
}

// Without the outputs, so a reference lists its names when the results cannot be read.
export function referenceRowsQueryOptions(
	project: string,
	name: string,
	type: string,
	version?: string,
) {
	return getListComponentsQueryOptions(
		project,
		name,
		type,
		version === undefined ? undefined : { version },
	);
}

/** Each type's url token, keyed by its component_type. */
export const typeTokens = (items: readonly ComponentTypeSummary[]) =>
	new Map(items.map((each) => [each.component_type, each.url_token]));

export function componentTypeQueryOptions(framework: string, type: string) {
	return getGetFrameworkComponentTypeQueryOptions(framework, type, {
		descriptions: true,
	});
}

// Read at the version the rows came from, so a version landing between the two reads
// cannot pair one version's rows with another's series.
export function componentSeriesQueryOptions(
	project: string,
	name: string,
	version: string,
) {
	return getGetNetworkSeriesIndexQueryOptions(project, name, { version });
}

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

// `added` holds the types the draft creates a row of, which a when_present type counts
// as presence though `counts` holds only the saved rows. `custom`, the count of the
// network's custom constraints, lists them after Global constraints, else last in the
// Network section; undefined, they are not listed.
interface TypeSectionsOptions {
	all: boolean;
	shown?: string;
	added?: ReadonlySet<string>;
	custom?: number;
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
	added: ReadonlySet<string> = new Set(),
) {
	return (
		visibility === "always" ||
		(visibility === "when_present" &&
			((counts[url_token] ?? 0) > 0 || added.has(url_token)))
	);
}

function listedTokens(
	ordered: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown, added }: TypeSectionsOptions,
): Set<string> {
	const listed = new Set(
		ordered
			.filter(
				(type) =>
					all || type.url_token === shown || isListed(type, counts, added),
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

/** Whether the type list hides a declared type until its advanced types are shown. */
export function isAdvancedType(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	token: string,
): boolean {
	return (
		declared.some((type) => type.url_token === token) &&
		!listedTokens(inListOrder(declared), counts, { all: false }).has(token)
	);
}

// `shown` is listed whatever its visibility, so the open type is always in the list,
// and a listed standard-type table brings its parent.
export function typeSections(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown, added, custom }: TypeSectionsOptions,
): { sections: TypeListSection[]; hides: boolean } {
	const ordered = inListOrder(declared);
	const listed = listedTokens(ordered, counts, { all, shown, added });
	const unfolded = listedTokens(ordered, counts, { all: false, shown, added });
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
	if (custom !== undefined) {
		const entry: ListedType = {
			token: CUSTOM_CONSTRAINTS,
			glyph: "custom_constraint",
			count: custom,
			advanced: false,
			children: [],
		};
		const network = sections.filter(({ slug }) => slug === "network").at(-1);
		const other = sections.findIndex(({ slug }) => slug === "other");
		if (network !== undefined) {
			const global = network.types.findIndex(
				({ token }) => token === GLOBAL_CONSTRAINTS,
			);
			network.types.splice(
				global === -1 ? network.types.length : global + 1,
				0,
				entry,
			);
		} else
			sections.splice(other === -1 ? sections.length : other, 0, {
				slug: "network",
				types: [entry],
			});
	}
	return {
		sections,
		hides: ordered.some(({ url_token }) => !unfolded.has(url_token)),
	};
}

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
		const network = await queryAgainIfCancelled(queryClient, {
			...networkOverviewQueryOptions(project, name, version),
			staleTime: "static",
		});
		const { items } = await queryAgainIfCancelled(queryClient, {
			...getListFrameworkComponentTypesQueryOptions(network.framework),
			staleTime: "static",
		});
		return { network, types: items };
	} catch (error) {
		if (isApiNotFound(error)) throw notFound();

		throw error;
	}
}

/** Exports the rows a Components tab grid shows as CSV, and says how many it wrote. */
export function exportShown(
	grid: DataGridHandle | null,
	{
		type,
		allColumns,
		shown,
		total,
		narrowed,
		lower,
		i18n,
		sent,
	}: {
		type: string;
		sent: UsageEvents["results_exported"];
		allColumns: boolean;
		shown: number;
		total: number;
		narrowed: boolean;
		// The rows' noun inside a sentence.
		lower: string;
		i18n: I18n;
	},
) {
	if (grid === null) return;
	grid.exportCsv({
		fileName: narrowed ? `${type}-filtered` : type,
		allColumns,
	});
	track("results_exported", sent);
	const of = i18n.number(total);
	const count = i18n.number(shown);
	toast.add({
		title: plural(shown, {
			one: "Exported # row as CSV",
			other: "Exported # rows as CSV",
		}),
		description: narrowed
			? t`Filtered view: ${count} of ${of} ${lower}`
			: undefined,
		type: "success",
	});
}

/** Whether the Components tab has a page for `type`: a type the framework declares, or custom constraints where it takes them. */
export async function hasTypePage(
	queryClient: QueryClient,
	framework: string,
	types: readonly ComponentTypeSummary[],
	type: string,
): Promise<boolean> {
	if (type !== CUSTOM_CONSTRAINTS)
		return types.some(({ url_token }) => url_token === type);
	const { supports_constraints } = await queryAgainIfCancelled(queryClient, {
		...getGetFrameworkQueryOptions(framework),
		staleTime: "static",
	});
	return supports_constraints;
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
		// A port's text names the base's port, as `bus1`'s calls it the first bus.
		description: isPortNumber(suffix) ? undefined : base.description,
		required: false,
		// A labelled member holds the family's value; a later port is an extra.
		default_rank: isPortNumber(suffix) ? null : base.default_rank,
	};
}

// The name the backend gave field `key` before fields were named by hand: the key
// title-cased as Python's `str.title()` does it.
function legacyDisplayName(key: string): string {
	return key
		.replaceAll("_", " ")
		.toLowerCase()
		.replace(
			/(^|[^a-z])([a-z])/g,
			(_, before: string, letter: string) => before + letter.toUpperCase(),
		);
}

/**
 * The key whose legacy display name `text` is, so an import still accepts a file headed
 * that way. Only a field or a port's key may be looked up by it: `Name` or
 * `Component Type` is a column of a file's own, not a legacy name.
 *
 * @example legacyKey("P Nom") // "p_nom"; legacyKey("Co2 Emissions") is "co2_emissions"
 */
export function legacyKey(text: string): string | undefined {
	const key = text.toLowerCase().replaceAll(" ", "_");
	return legacyDisplayName(key) === text ? key : undefined;
}

// The port number `text` names when `name` is a base's display name: the name with the
// number in place of a trailing one, else after a space, as `memberField` names a member.
function portIn(name: string, text: string): string | undefined {
	const stem = /\d$/.test(name) ? name.replace(/\d+$/, "") : `${name} `;
	const port = text.startsWith(stem) ? text.slice(stem.length) : "";
	return isPortNumber(port) ? port : undefined;
}

/**
 * The port number of the member of `family` whose legacy display name `text` is, as
 * `memberField` would name it from the base's legacy name.
 *
 * @example legacyPort(link.cyclic_delay, "Cyclic Delay 2") // "2"; "Bus2" for bus1's is "2"
 */
export function legacyPort(
	family: PortFamily,
	text: string,
): string | undefined {
	return portIn(legacyDisplayName(family.base), text);
}

/**
 * The port number of the member whose display name `text` is, as `memberField` names it
 * from `base`'s display name, whether or not a row holds that member.
 *
 * @example displayedPort(bus1, "Bus 2") // "2" for a base named "Bus 1"
 */
export function displayedPort(
	base: FieldDescription,
	text: string,
): string | undefined {
	return portIn(base.display_name, text);
}

/**
 * The port-family member `key` names, whether or not a row holds it; `input` is false
 * for a member of an output family.
 */
export function familyMember(
	description: ComponentTypeDescription,
	key: string,
): { field: FieldDescription; input: boolean } | undefined {
	for (const family of description.port_families) {
		const base = description.fields.find((each) => each.name === family.base);
		if (base === undefined || !new RegExp(family.pattern).test(key)) continue;
		return {
			field: {
				...memberField(base, key, memberSuffix(family.name, key)),
				references: family.references,
			},
			input: family.input && !base.is_output,
		};
	}
	return undefined;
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

/**
 * Whether a value is no value: a number field's "NaN" is the framework's word for one,
 * while a text field's "NaN" is text and its empty string is no value.
 */
export function hasNoValue(field: FieldDescription, value: unknown): boolean {
	if (value === null || value === undefined) return true;
	return field.value_type === "float" || field.value_type === "int"
		? value === "NaN" || (typeof value === "number" && Number.isNaN(value))
		: value === "";
}

export const isSet = (row: ComponentBody, key: string) =>
	row[key] !== undefined && row[key] !== null;

/**
 * A field only a series can fill is left to the server, which a draft cannot satisfy
 * until series are edited.
 */
export const requiredEmpty = (field: FieldDescription, body: Attributes) =>
	field.required === true &&
	!field.is_output &&
	field.series_support !== "required" &&
	field.name !== "name" &&
	(body[field.name] === undefined ||
		body[field.name] === null ||
		body[field.name] === "");

/**
 * For a required reference, the name `values` holds when the draft deletes what it
 * names. `tokens` maps a component_type to its url token. An untyped reference whose
 * field allows several types matches a delete of any of them with that name.
 */
export function deletedReferenceIn(
	tokens: ReadonlyMap<string, string>,
	draft: Draft,
): (field: FieldDescription, values: Attributes) => string | undefined {
	const byKey = new Map(
		[...tokens].map(([kind, token]) => [kind.trim().toLowerCase(), token]),
	);
	return (field, values) => {
		const reference = field.references;
		const value = values[field.name];
		if (
			reference?.kind !== "component" ||
			reference.strength !== "required" ||
			typeof value !== "string"
		) {
			return undefined;
		}
		const named =
			reference.type_from_field === null
				? reference.component_types
				: [values[reference.type_from_field]];
		return named.some((kind) => {
			const token =
				typeof kind === "string"
					? byKey.get(kind.trim().toLowerCase())
					: undefined;
			return token !== undefined && deletedNamed(draft, token, value);
		})
			? value
			: undefined;
	};
}

export const deletedMessage = (i18n: I18n, name: string) =>
	i18n._(msg`${name} is deleted in your draft.`);

export const requiredMessage = (field: FieldDescription) => {
	const label = field.display_name;
	return t`${label} is required.`;
};

/**
 * Why `text` cannot name a component; `own` is the name the
 * component already holds.
 */
export function nameProblem(
	text: string,
	own: string,
	inUse: ReadonlySet<string>,
): string | undefined {
	const name = text.trim();
	if (name === "") return t`A name is required.`;
	if (name === "." || name === "..")
		return t`A component cannot be named ${name}.`;
	if (name !== own && inUse.has(name)) return t`${name} is already in use.`;
	return undefined;
}

/**
 * A warning for a GlobalConstraint left at PyPSA's default sense `==`, which holds a
 * primary-energy total at the constant rather than capping it.
 */
export function senseWarning(
	componentType: string,
	fields: readonly FieldDescription[],
	texts: Readonly<Record<string, string>>,
): string | undefined {
	if (componentType !== "GlobalConstraint") return undefined;
	const effective = (name: string) => {
		const text = texts[name]?.trim() ?? "";
		return text !== ""
			? text
			: fields.find((field) => field.name === name)?.default;
	};
	return effective("type") === "primary_energy" && effective("sense") === "=="
		? t`With == the total is held at the constant; a cap needs <=.`
		: undefined;
}

/** Each carrier's colour as the draft leaves it, null for one with none. */
export const carrierColours = (
	draft: Draft | undefined,
	carriers: readonly ComponentBody[],
): ReadonlyMap<string, string | null> =>
	new Map(
		overlayRows(draft, "carriers", "Carrier", carriers).flatMap((row) =>
			row.status === "deleted"
				? []
				: [
						[
							row.body.name,
							typeof row.body.color === "string" ? row.body.color : null,
						] as const,
					],
		),
	);

/**
 * One past the highest `<base> N` taken, never a gap below it.
 *
 * @example nextFreeName("G1", ["G1", "G1 3"]) // "G1 4"
 */
export function nextFreeName(base: string, names: Iterable<string>): string {
	// BigInt, as a Number past 2^53 rounds back onto a name already taken.
	let highest = 0n;
	for (const name of names) {
		const rest = name === base ? "1" : name.slice(base.length + 1);
		if (
			(name === base || name.startsWith(`${base} `)) &&
			/^\d+$/.test(rest) &&
			BigInt(rest) > highest
		)
			highest = BigInt(rest);
	}
	return `${base} ${highest + 1n}`;
}

/**
 * The name to put after `above`, counting on from its trailing number, padded to its
 * width, past the names in `taken`. A name with no trailing number, or none at all,
 * gives `nextFreeName` of it or of `base`.
 *
 * @example nameAfter("G09", new Set(["G10"]), "New generator") // "G11"
 */
export function nameAfter(
	above: string,
	taken: ReadonlySet<string>,
	base: string,
): string {
	const numbered = /^(.*?)(\d+)$/.exec(above);
	if (numbered === null)
		return nextFreeName(above === "" ? base : above, taken);
	const [, prefix = "", digits = ""] = numbered;
	// BigInt, as a Number past 2^53 rounds back onto a name already taken.
	for (let next = BigInt(digits) + 1n; ; next++) {
		const name = `${prefix}${String(next).padStart(digits.length, "0")}`;
		if (!taken.has(name)) return name;
	}
}

// Ranked and required fields, a field a row sets, one a series holds, and the
// unit-commitment inputs where a row is committable. The old app read the same stored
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

/** "Series · N steps", or "Series" where the count is not known (`NaN`). */
export const seriesLabel = (steps: number) =>
	Number.isNaN(steps)
		? t`Series`
		: plural(steps, { one: "Series · # step", other: "Series · # steps" });

/** "N steps", or "Series" where the count is not known (`NaN`). */
export const seriesStepsLabel = (steps: number) =>
	Number.isNaN(steps)
		? t`Series`
		: plural(steps, { one: "# step", other: "# steps" });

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

/**
 * The series of `type` the draft holds and `held` does not, a removal aside. One with
 * whole values counts them; one of typed cells alone, the time axis the series part
 * rests on, else `timesteps`, the network's at that version, else `NaN` while no count
 * is known.
 */
export function draftOnlySeries(
	held: TypeSeries,
	draft: SeriesDraft | undefined,
	type: string,
	timesteps: number | undefined,
): TypeSeries {
	// A component may be named `__proto__`.
	const found: Record<string, Record<string, number>> = Object.create(null);
	for (const each of changedSeries(draft)) {
		if (
			each.type !== type ||
			each.removed ||
			stepsOf(held, each.attribute, each.component) !== undefined
		)
			continue;
		const lengths =
			found[each.attribute] ?? (Object.create(null) as Record<string, number>);
		found[each.attribute] = lengths;
		lengths[each.component] =
			each.values?.length ?? draft?.baseAxis?.count ?? timesteps ?? Number.NaN;
	}
	return found;
}

/** `held` with each series of `added` it lacks. */
export function withSeries(held: TypeSeries, added: TypeSeries): TypeSeries {
	if (Object.keys(added).length === 0) return held;
	const merged: Record<string, Record<string, number>> = Object.create(null);
	for (const attribute of new Set([
		...Object.keys(held),
		...Object.keys(added),
	])) {
		merged[attribute] = Object.assign(
			Object.create(null) as Record<string, number>,
			added[attribute],
			held[attribute],
		);
	}
	return merged;
}

/** `series` less each series of `type` the draft removes, so the cell shows its value. */
export function withoutRemoved(
	series: TypeSeries,
	draft: SeriesDraft | undefined,
	type: string,
): TypeSeries {
	const gone = changedSeries(draft).filter(
		(each) => each.type === type && each.removed,
	);
	if (gone.length === 0) return series;
	const kept: Record<string, Record<string, number>> = Object.create(null);
	for (const attribute of Object.keys(series)) {
		kept[attribute] = Object.assign(
			Object.create(null) as Record<string, number>,
			series[attribute],
		);
	}
	for (const each of gone) delete kept[each.attribute]?.[each.component];
	return kept;
}

// From the table's own series, so a removal that does not apply to the version shown
// is not counted.
export function seriesChangedNames(
	saved: TypeSeries,
	draft: TypeSeries,
	shown: TypeSeries,
): Set<string> {
	const names = new Set<string>();
	for (const attribute of Object.keys(draft))
		for (const name of Object.keys(draft[attribute] ?? {})) names.add(name);
	for (const attribute of Object.keys(saved))
		for (const name of Object.keys(saved[attribute] ?? {}))
			if (!Object.hasOwn(shown[attribute] ?? {}, name)) names.add(name);
	return names;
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

// The outputs by component then attribute, leaving out the components in `skip`.
export function outputValuesBeside(
	outputs: ComponentOutputs | undefined,
	skip: ReadonlySet<string>,
): OutputValues {
	// A component may be named `__proto__`.
	const values: Record<string, Record<string, number>> = Object.create(null);
	for (const [name, held] of Object.entries(outputs?.values ?? {})) {
		if (!skip.has(name)) values[name] = held;
	}
	return values;
}

// The lengths of the longer outputs by attribute then component.
export function outputSeriesOf(
	outputs: ComponentOutputs | undefined,
): TypeSeries {
	const series: Record<string, Record<string, number>> = {};
	for (const [name, held] of Object.entries(outputs?.series ?? {})) {
		for (const [attribute, length] of Object.entries(held)) {
			let lengths = series[attribute];
			if (lengths === undefined) {
				lengths = Object.create(null) as Record<string, number>;
				series[attribute] = lengths;
			}
			lengths[name] = length;
		}
	}
	return series;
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

const outputFamilyOf = (description: ComponentTypeDescription, name: string) =>
	description.port_families.find(
		(each) => !each.input && new RegExp(each.pattern).test(name),
	);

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
	const family = outputFamilyOf(description, output.name);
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

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

// Commas are read as thousands separators only where they group digits in threes.
const GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?$/;

// `Number` alone would also read hex, binary and octal.
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function withoutGrouping(text: string): string | undefined {
	if (!text.includes(",")) return text;
	return GROUPED.test(text) ? text.replaceAll(",", "") : undefined;
}

/**
 * A float takes "Infinity", "-Infinity" and "NaN" when its default is one of them,
 * which is how the contract marks an ExtendedFloat.
 */
export function takesNonFinite(field: FieldDescription): boolean {
	return (
		field.value_type === "float" &&
		typeof field.default === "string" &&
		NON_FINITE.includes(field.default)
	);
}

export function shownDefault(
	i18n: I18n,
	field: FieldDescription,
): string | undefined {
	if (hasNoValue(field, field.default)) return undefined;
	const fallback = field.default;
	const choice = field.allowed_values?.find((each) => each.value === fallback);
	if (choice !== undefined) return choiceLabel(choice);
	return shownValue(
		i18n,
		field.value_type === "float" ? unboundedAsNumber(fallback) : fallback,
	);
}

export const choiceLabel = (choice: SolveOptionChoice) =>
	choice.label ?? choice.value;

export function resetLabel(i18n: I18n, field: FieldDescription): string {
	const shown = shownDefault(i18n, field);
	return shown === undefined
		? t`Reset to default`
		: t`Reset to default (${shown})`;
}

/**
 * `parseValue` for text a person types into a cell or the panel, which also takes the
 * ∞ and -∞ an unbounded number is shown as.
 */
export function parseTyped(
	field: FieldDescription,
	text: string,
): { value: unknown } | { error: string } {
	return parseValue(
		field,
		field.value_type === "float"
			? text.trim().replace(/^(-?)∞$/, "$1Infinity")
			: text,
	);
}

/** A float's saved "Infinity" or "-Infinity" as the ∞ or -∞ the panel shows; any other text as it is. */
export function unboundedAsGlyph(
	field: FieldDescription,
	text: string,
): string {
	return field.value_type === "float" &&
		(text === "Infinity" || text === "-Infinity")
		? text.replace("Infinity", "∞")
		: text;
}

// Text left empty resets the field to its default, which a required field refuses.
export function parseValue(
	field: FieldDescription,
	text: string,
): { value: unknown } | { error: string } {
	const trimmed = text.trim();
	if (trimmed === "") {
		return field.required === true
			? { error: requiredMessage(field) }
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
			if (digits === undefined || !/^[+-]?\d+$/.test(digits)) {
				return { error: t`Enter a whole number.` };
			}
			const number = Number(digits);
			return Number.isSafeInteger(number)
				? { value: number }
				: { error: t`That number is too large to keep exactly.` };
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
					? t`Enter a number, ∞, -∞ or NaN.`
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

/**
 * The one component type an input's required reference names, where it names one and
 * no catalogue: a new component may take the name when that type holds one component.
 */
export function loneReferenceTarget(
	field: FieldDescription,
	tokens: ReadonlyMap<string, string>,
): { componentType: string; token: string } | undefined {
	if (
		field.is_output ||
		field.required !== true ||
		field.references?.strength !== "required" ||
		field.references.also_catalogue === true
	)
		return undefined;
	if (field.references.component_types.length !== 1) return undefined;
	return referenceTargets(field.references, tokens)[0];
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

// Null is a reset, which the required check decides. A copied value is checked as
// stored, whitespace and all, so fill down cannot spread one.
const isOutsideAllowed = (field: FieldDescription, value: unknown) =>
	field.allowed_values != null &&
	value !== null &&
	value !== undefined &&
	!field.allowed_values.some((choice) => choice.value === value);

const typedChoice = (text: string) => {
	const trimmed = text.trim();
	return trimmed === "" ? null : trimmed;
};

export interface CellWrite {
	row: DraftRow;
	field: string;
	value: unknown;
}

export interface SkippedCells {
	key: string;
	// The component's name now, which a draft rename changes and `key` does not.
	name: string;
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

const readOnly = (name: string) => t`${name} is read-only`;

/**
 * Plans the writes for pasted or typed cell text. A Results cell is listed as
 * read-only. A name is never written, and is listed only with `listUnwritable`. A
 * deleted row is listed once. An expression over several lines, held or written, is
 * listed. A cell the text leaves as it is is neither written nor listed, but is
 * accepted, as every cell written is. `ruled` holds the skipped cells a rule refused:
 * the type's own `rules` or a field's allowed values.
 */
export function planCells(
	cells: readonly GridCell[],
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
	{
		checkboxesOnly = false,
		listUnwritable = false,
		rules,
	}: {
		checkboxesOnly?: boolean;
		listUnwritable?: boolean;
		// The type's own rules, which refuse a row or a field's text.
		rules?: Pick<EditScope, "type" | "editable" | "fieldProblem">;
	} = {},
): {
	writes: CellWrite[];
	skipped: SkippedCells[];
	ruled: SkippedCells[];
	accepted: { rowId: string; colId: string }[];
} {
	const rowsById = new Map(rows.map((row) => [tickId(row), row]));
	const fieldsByName = new Map(fields.map((each) => [each.name, each]));
	const writes: CellWrite[] = [];
	const skipped: SkippedCells[] = [];
	const ruled: SkippedCells[] = [];
	const accepted: { rowId: string; colId: string }[] = [];
	const deleted = new Map<string, SkippedCells>();
	for (const cell of cells) {
		const row = rowsById.get(cell.rowId);
		const field = fieldsByName.get(cell.colId);
		if (row === undefined) continue;
		const skip = (reason: string) =>
			skipped.push({ key: row.key, name: row.body.name, reason, cells: 1 });
		const rule = (reason: string) => {
			skip(reason);
			ruled.push({ key: row.key, name: row.body.name, reason, cells: 1 });
		};
		const listDeleted = () => {
			const listed = deleted.get(row.key);
			if (listed === undefined) {
				const entry = {
					key: row.key,
					name: row.body.name,
					reason: t`Deleted`,
					cells: 1,
				};
				deleted.set(row.key, entry);
				skipped.push(entry);
			} else {
				listed.cells++;
			}
		};
		if (field === undefined) {
			if (listUnwritable && cell.colId === "name") {
				if (row.status === "deleted") listDeleted();
				else skip(t`name can't be written`);
			}
			continue;
		}
		const name = field.name;
		const apart = heldApart(row, field, series);
		const typed =
			"text" in cell
				? cell.text
				: typeof cell.value === "string"
					? cell.value
					: undefined;
		const problem =
			typed === undefined ? undefined : rules?.fieldProblem?.(name, typed);
		if (field.is_output) {
			skip(readOnly(name));
		} else if (row.status === "deleted") {
			listDeleted();
		} else if (checkboxesOnly && !isTrueFalse(field)) {
			skip(t`${name} is not a checkbox`);
		} else if (apart !== undefined) {
			skip(apart);
		} else if (rules !== undefined && !rules.editable(row)) {
			rule(readOnly(name));
		} else if (
			rules !== undefined &&
			(spansLines(rules.type, name, row.body[name]) ||
				spansLines(rules.type, name, typed))
		) {
			rule(t`${name} spans several lines`);
		} else if (problem !== undefined) {
			rule(problem);
		} else if (
			isOutsideAllowed(
				field,
				"text" in cell ? typedChoice(cell.text) : cell.value,
			)
		) {
			rule(t`${name} takes only its listed values`);
		} else if (
			field.required === true &&
			blank("text" in cell ? cell.text : cell.value)
		) {
			skip(t`${name} is required`);
		} else {
			const parsed =
				"text" in cell
					? parseTyped(field, cell.text)
					: { value: cell.value ?? null };
			if ("error" in parsed) {
				const { error } = parsed;
				skip(t`${name}: ${error}`);
			} else {
				accepted.push({ rowId: tickId(row), colId: name });
				if (!sameValue(parsed.value, row.body[name] ?? null)) {
					writes.push({ row, field: name, value: parsed.value });
				}
			}
		}
	}
	return { writes, skipped, ruled, accepted };
}

/**
 * Plans a fill down: each column's top cell, written into the cells below it. A top
 * cell that cannot be copied, in a deleted row or holding a series or a curve, is
 * listed instead.
 */
export function filledCells(
	{ rowIds, colIds }: { rowIds: readonly string[]; colIds: readonly string[] },
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
): { cells: GridCell[]; skipped: SkippedCells[] } {
	const [first, ...below] = rowIds;
	const source = rows.find((row) => tickId(row) === first);
	const fieldsByName = new Map(fields.map((each) => [each.name, each]));
	const chosen = colIds.flatMap((colId) => {
		const field = fieldsByName.get(colId);
		return field === undefined ? [] : [field];
	});
	const filled = chosen.filter((field) => !field.is_output);
	if (source === undefined || below.length === 0) {
		return { cells: [], skipped: [] };
	}
	const rowsById = new Map(rows.map((row) => [tickId(row), row]));
	const readOnlyCells = below.flatMap((rowId) => {
		const row = rowsById.get(rowId);
		return row === undefined
			? []
			: chosen
					.filter((field) => field.is_output)
					.map((field) => ({
						key: row.key,
						name: row.body.name,
						reason: readOnly(field.name),
						cells: 1,
					}));
	});
	if (source.status === "deleted") {
		const cells = below.length * filled.length;
		return {
			cells: [],
			skipped: [
				...readOnlyCells,
				...(cells === 0
					? []
					: [
							{
								key: source.key,
								name: source.body.name,
								reason: t`Deleted`,
								cells,
							},
						]),
			],
		};
	}
	const cells: GridCell[] = [];
	const skipped: SkippedCells[] = [...readOnlyCells];
	for (const field of filled) {
		const apart = heldApart(source, field, series);
		if (apart !== undefined) {
			skipped.push({
				key: source.key,
				name: source.body.name,
				reason: apart,
				cells: below.length,
			});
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
	const rowsById = new Map(rows.map((row) => [tickId(row), row]));
	const columns = fields.filter(
		(each) =>
			isTrueFalse(each) && !each.is_output && colIds.includes(each.name),
	);
	const changeable = rowIds.flatMap((rowId) => {
		const row = rowsById.get(rowId);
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

// Each cell of the range the draft changes, but a name, unless `names`: only its own
// Revert and Undo put a rename back, which takes the references to it back too, and a
// held typed reference at its saved text, which a Revert would only hold again.
export function revertedCells(
	{ rowIds, colIds }: CellRange,
	rows: readonly DraftRow[],
	revertible: (row: DraftRow, field: string) => boolean,
	names = false,
): { row: DraftRow; field: string }[] {
	const rowsById = new Map(rows.map((row) => [tickId(row), row]));
	return rowIds.flatMap((rowId) => {
		const row = rowsById.get(rowId);
		if (row?.status !== "updated") return [];
		return row.changed
			.filter(
				(field) =>
					(names || field !== "name") &&
					colIds.includes(field) &&
					revertible(row, field),
			)
			.map((field) => ({ row, field }));
	});
}

export function incomingFields(
	referencedBy: readonly IncomingReference[],
	tokens: ReadonlyMap<string, string>,
): IncomingField[] {
	return referencedBy.flatMap((reference) => {
		const holder = tokens.get(reference.component_type);
		return holder === undefined
			? []
			: [
					{
						type: holder,
						field: reference.field,
						pattern: reference.pattern,
						typeFromField: null,
					},
				];
	});
}

// The type's own references whose type a sibling field holds, as a Shape's `idx`.
export function typedFields(
	description: ComponentTypeDescription,
	type: string,
): IncomingField[] {
	return [
		...description.fields.map((each) => ({
			field: each.name,
			pattern: null,
			references: each.references,
		})),
		...description.port_families.map((each) => ({
			field: each.name,
			pattern: each.pattern,
			references: each.references,
		})),
	].flatMap(({ field, pattern, references }) => {
		const typeFromField = references?.type_from_field;
		return typeof typeFromField === "string"
			? [{ type, field, pattern, typeFromField }]
			: [];
	});
}

// Fields before port families, as the backend finds an attribute's reference.
export function referenceFields(
	description: ComponentTypeDescription,
): ReferenceField[] {
	return [
		...description.fields.map((each) => ({
			field: each.name,
			pattern: null,
			references: each.references,
		})),
		...description.port_families.map((each) => ({
			field: each.name,
			pattern: each.pattern,
			references: each.references,
		})),
	].flatMap(({ field, pattern, references }) =>
		references?.kind === "component"
			? [
					{
						field,
						pattern,
						componentTypes: references.component_types,
						typeFromField: references.type_from_field,
					},
				]
			: [],
	);
}

export interface LoadedRenameScope {
	scope: RenameScope;
	// Whether `scope` still holds every saved component a rename of `key` in `draft`
	// needs: they were read at the draft's base, which another tab may have moved.
	covers: (draft: Draft, key: EntryKey) => boolean;
}

// Descriptions are read only for the fields `fieldsNaming` finds, from the cache the page
// fills, so most renames read nothing. Saved components are read only for the types
// `savedNeeded` names, at the draft's base.
export async function loadRenameScope(
	queryClient: QueryClient,
	{
		project,
		name,
		framework,
	}: {
		project: string;
		name: string;
		framework: string;
	},
	componentType: string,
	incoming: readonly IncomingField[],
	draft: Draft | undefined,
	key: EntryKey,
	// False reads the saved rows without their results, so a results read that fails
	// cannot stop the caller.
	withResults = true,
): Promise<LoadedRenameScope> {
	const naming = draft === undefined ? [] : fieldsNaming(draft, key, incoming);
	const typed = await Promise.all(
		naming.map(async (each) => {
			const description = await queryClient.ensureQueryData(
				componentTypeQueryOptions(framework, each.type),
			);
			const reference =
				each.pattern === null
					? description.fields.find((field) => field.name === each.field)
							?.references
					: description.port_families.find(
							(family) => family.name === each.field,
						)?.references;
			return { ...each, typeFromField: reference?.type_from_field ?? null };
		}),
	);
	const read =
		draft === undefined ? new Set<string>() : savedNeeded(draft, key, typed);
	const readAt = draft?.baseVersion;
	const saved = new Map<string, ComponentBody>();
	await Promise.all(
		[...read].map(async (type) => {
			const page = await (withResults
				? queryClient
						.ensureQueryData(
							componentRowsQueryOptions(project, name, type, readAt),
						)
						.catch((error: unknown) => {
							if (isApiNotFound(error)) throw error;
							return queryClient.ensureQueryData(
								referenceRowsQueryOptions(project, name, type, readAt),
							);
						})
				: queryClient.ensureQueryData(
						referenceRowsQueryOptions(project, name, type, readAt),
					));
			for (const body of page.items)
				saved.set(JSON.stringify([type, body.name]), body);
		}),
	);
	return {
		scope: {
			incoming: typed,
			componentType,
			savedOf: (type, component) =>
				saved.get(JSON.stringify([type, component])),
		},
		covers: (current, renamed) => {
			const needed = [...savedNeeded(current, renamed, typed)];
			return (
				fieldsNaming(current, renamed, incoming).every((each) =>
					naming.includes(each),
				) &&
				(needed.length === 0 ||
					(current.baseVersion === readAt &&
						needed.every((type) => read.has(type))))
			);
		},
	};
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

// The name the draft and a save's refusals give a row: a create's id, else its key.
export const draftId = (row: DraftRow) => row.id ?? row.key;

/**
 * The grid's ID for a saved row's key. A key that looks like a created row's ID gains a
 * prefix of its own, so no saved name can take a created row's ID.
 */
export const savedRowId = (key: string) =>
	/^[ck]:/.test(key) ? `k:${key}` : key;

// A created row keeps its id through a rename, which changes its key.
export const tickId = (row: DraftRow) =>
	row.id === undefined ? savedRowId(row.key) : `c:${row.id}`;

// The prefixes the old app gave a statistic column. No grid shows one now, and a stored
// choice that names one drops it.
const MEASURE = "measure:";
const CUSTOM = "statistic:";

export const isStatisticName = (name: string) =>
	name.startsWith(MEASURE) || name.startsWith(CUSTOM);

/** Whether `name` is an output of the type, or a member of an output family. */
export const isResultColumn = (
	description: ComponentTypeDescription,
	name: string,
) =>
	description.fields.some((each) => each.is_output && each.name === name) ||
	outputFamilyOf(description, name) !== undefined;

// What tells one failed read from another, for telling each once.
export const signatureOf = (error: unknown) => {
	const problem = problemOf(error);
	return JSON.stringify([
		problem?.type ?? null,
		problem?.status ?? null,
		problem?.detail ?? (error instanceof Error ? error.message : null),
	]);
};

/** "N cells not written", counting every cell of the skipped entries. */
export function notWritten(skipped: readonly SkippedCells[]) {
	const count = skipped.reduce((sum, each) => sum + each.cells, 0);
	return plural(count, {
		one: "# cell not written",
		other: "# cells not written",
	});
}

/** What the grid waits for after an edit sets `field` to `value`, which a reset can leave unmatched. */
export const keptAs = (field: string, value: unknown): KeptEdit<DraftRow> => ({
	landed: (row) => sameValue(row.body[field] ?? null, value),
});

/** Whether the cell is an empty one of a field that takes a series, with a static value to start it from. */
export function canStartSeries(field: FieldDescription, row: DraftRow) {
	return (
		field.series_support !== "none" &&
		!field.is_output &&
		row.status !== "deleted" &&
		!(row.status === "created" && requiredEmpty(field, row.body)) &&
		fallbackOf(field, row.body[field.name]) !== undefined
	);
}

export const tableOf = (componentType: string) =>
	componentType === "" ? undefined : componentType.toLowerCase();

/** The room the help ⓘ takes beside a column's name, in pixels. */
export const HELP_ROOM = 20;

/**
 * The width a column's header needs: about 6.5px a character of its 12.5px type, plus
 * its padding, menu button and sort arrow, and `beside` for what sits by the name.
 * Fitting a column to its content measures the cells, as the header renders after it.
 */
export const headerWidth = (header: string, beside = 0) =>
	header.length * 6.5 + 90 + beside;

/** A column's starting width: its header's, and at least 136, which holds a pill of "105,120 steps". */
export const columnWidth = (header: string, beside = 0) =>
	Math.max(headerWidth(header, beside), 136);
