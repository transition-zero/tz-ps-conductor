import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	draftOnlySeries,
	familyMember,
	type TypeSeries,
	withSeries,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { addressed, type SeriesDraft } from "@/features/drafts/series-draft";

export const PAGE_SIZE = 8;

// Without `attribute`, the first attribute holding a series. A filter's values are
// `filterKey`s, ORed within a field and ANDed across fields.
export interface SeriesSetSearch {
	attribute?: string;
	page?: number;
	name?: string;
	// One component by its exact name, as the panel's Open asks for it.
	component?: string;
	series?: "with" | "without";
	filter?: Record<string, string[]>;
}

const text = (value: unknown) =>
	typeof value === "string" || typeof value === "number"
		? String(value)
		: undefined;

/** The full page's search, dropping what it cannot read; `filter` may arrive as its JSON. */
export function readSeriesSetSearch(
	search: Record<string, unknown>,
): SeriesSetSearch {
	const attribute = text(search.attribute);
	const name = text(search.name);
	const component = text(search.component);
	const page = Number(text(search.page));
	const filter = readFilter(search.filter);
	// Every key named, a rejected one as undefined, so no raw value is merged back in.
	return {
		attribute: attribute || undefined,
		page: Number.isInteger(page) && page > 1 ? page : undefined,
		name: name || undefined,
		component: component || undefined,
		series:
			search.series === "with" || search.series === "without"
				? search.series
				: undefined,
		filter,
	};
}

function readFilter(raw: unknown): Record<string, string[]> | undefined {
	let value = raw;
	if (typeof raw === "string") {
		try {
			value = JSON.parse(raw);
		} catch {
			return undefined;
		}
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	const entries = Object.entries(value).flatMap(([key, values]) => {
		const kept = Array.isArray(values)
			? values.flatMap((each) => {
					const scalar = typeof each === "boolean" ? String(each) : text(each);
					return scalar === undefined ? [] : [scalar];
				})
			: [];
		return kept.length > 0 ? [[key, kept] as const] : [];
	});
	return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

export const takesSeries = (field: FieldDescription) =>
	!field.is_output && field.series_support !== "none";

export const isOutputSeries = (field: FieldDescription) =>
	field.is_output && field.series_support !== "none";

/**
 * The field `attribute` names, a port-family member among them, when it is an input
 * that takes a series or an output that is one; the route and the picker both ask it.
 */
export function seriesField(
	description: ComponentTypeDescription,
	attribute: string | undefined,
): FieldDescription | undefined {
	if (attribute === undefined) return undefined;
	const field =
		description.fields.find((each) => each.name === attribute) ??
		familyMember(description, attribute)?.field;
	return field !== undefined && (takesSeries(field) || isOutputSeries(field))
		? field
		: undefined;
}

/**
 * The series of `type` once the draft is over `saved`: one it removes is unset, and one
 * only it holds is added. `draft` is left out where its edits do not hold.
 */
export function heldWithDraft(
	saved: TypeSeries,
	draft: SeriesDraft | undefined,
	type: string,
	steps: number,
): TypeSeries {
	const held = withSeries(saved, draftOnlySeries(saved, draft, type, steps));
	const removed = [...addressed(draft?.removed ?? {})].filter(
		([address]) => address.type === type,
	);
	if (removed.length === 0) return held;
	const kept: Record<string, Record<string, number>> = Object.create(null);
	for (const [attribute, lengths] of Object.entries(held))
		kept[attribute] = Object.assign(
			Object.create(null) as Record<string, number>,
			lengths,
		);
	for (const [{ attribute, component }] of removed) {
		const lengths = kept[attribute];
		if (lengths === undefined) continue;
		delete lengths[component];
		if (Object.keys(lengths).length === 0) delete kept[attribute];
	}
	return kept;
}

/** `held` with only the components `keys` names, an attribute left with none dropped. */
export function heldBy(
	held: TypeSeries,
	keys: ReadonlySet<string>,
): TypeSeries {
	const kept: Record<string, Record<string, number>> = Object.create(null);
	for (const [attribute, lengths] of Object.entries(held)) {
		const named = Object.entries(lengths).filter(([key]) => keys.has(key));
		if (named.length > 0) kept[attribute] = Object.fromEntries(named);
	}
	return kept;
}

/**
 * The attribute shown without one in the URL: the first holding a series, else the
 * first that can, each in the grid's rank order.
 */
export function defaultAttribute(
	fields: readonly FieldDescription[],
	held: (attribute: string) => boolean,
): string | undefined {
	const rank = (field: FieldDescription) =>
		field.default_rank ?? Number.MAX_SAFE_INTEGER;
	const ranked = [...fields].sort((a, b) => rank(a) - rank(b));
	return (ranked.find((field) => held(field.name)) ?? ranked[0])?.name;
}

export const filterKey = (value: unknown) =>
	value === undefined || value === null ? "" : String(value);

export interface FilterField {
	field: FieldDescription;
	// The keys the rows hold, in order, the unset key last.
	keys: string[];
}

/**
 * Every text and true/false input, references first, with the values the rows hold
 * and those `chosen` names. A field holding one value across every row filters
 * nothing, so it is left out, unless a value is chosen for it, which stays to clear.
 */
export function filterFields(
	description: ComponentTypeDescription,
	rows: readonly DraftRow[],
	chosen: Readonly<Record<string, readonly string[]>> = {},
): FilterField[] {
	const candidates = description.fields.filter(
		(field) =>
			!field.is_output &&
			field.name !== "name" &&
			(field.value_type === "string" || field.value_type === "bool"),
	);
	const ordered = [
		...candidates.filter((field) => field.references !== null),
		...candidates.filter((field) => field.references === null),
	];
	return ordered.flatMap((field) => {
		const picked = Object.hasOwn(chosen, field.name)
			? (chosen[field.name] ?? [])
			: [];
		const keys = [
			...new Set([
				...rows.map((row) => filterKey(row.body[field.name])),
				...picked,
			]),
		];
		if (keys.length < 2 && picked.length === 0) return [];
		keys.sort((a, b) =>
			a === ""
				? 1
				: b === ""
					? -1
					: a.localeCompare(b, undefined, { numeric: true }),
		);
		return [{ field, keys }];
	});
}

export function matchRows(
	rows: readonly DraftRow[],
	{ name, component, series, filter = {} }: SeriesSetSearch,
	fields: readonly FilterField[],
	holds: (row: DraftRow) => boolean,
): DraftRow[] {
	const part = name?.toLowerCase();
	const chosen = fields.flatMap(({ field }) => {
		const keys = filter[field.name];
		return keys === undefined ? [] : [[field.name, new Set(keys)] as const];
	});
	return rows.filter(
		(row) =>
			(part === undefined || row.body.name.toLowerCase().includes(part)) &&
			(component === undefined || row.body.name === component) &&
			(series === undefined || (series === "with") === holds(row)) &&
			chosen.every(([key, keys]) => keys.has(filterKey(row.body[key]))),
	);
}

export interface SetPage {
	page: number;
	pages: number;
	first: number;
	rows: DraftRow[];
}

/** The page `asked` of `matched`, kept within the pages there are. */
export function pageOf(matched: readonly DraftRow[], asked = 1): SetPage {
	const pages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
	const page = Math.min(Math.max(1, asked), pages);
	const first = (page - 1) * PAGE_SIZE;
	return {
		page,
		pages,
		first,
		rows: matched.slice(first, first + PAGE_SIZE),
	};
}

export function dropEmpty(search: SeriesSetSearch): SeriesSetSearch {
	return Object.fromEntries(
		Object.entries(search).filter(
			([, value]) =>
				value !== undefined &&
				value !== "" &&
				!(typeof value === "object" && Object.keys(value).length === 0),
		),
	);
}
