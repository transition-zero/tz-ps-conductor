import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { isSeriesCapable } from "#/features/components/grid/grid-fields";

export const PAGE_SIZE = 8;

// Without `version`, the network's current version; without `attribute`, the first
// attribute holding a series. A filter's values are `filterKey`s, ORed within a field
// and ANDed across fields.
export interface SeriesSetSearch {
	attribute?: string;
	version?: string;
	page?: number;
	name?: string;
	series?: "with" | "without";
	filter?: Record<string, string[]>;
}

// The router leaves every search value a string, so `filter` arrives as its JSON.
export function readSeriesSetSearch(
	search: Record<string, unknown>,
): SeriesSetSearch {
	const text = (value: unknown) =>
		typeof value === "string" || typeof value === "number"
			? String(value)
			: undefined;
	const attribute = text(search.attribute);
	const version = text(search.version);
	const name = text(search.name);
	const page = Number(search.page);
	const filter = readFilter(search.filter);
	return {
		...(attribute && { attribute }),
		...(version && { version }),
		...(Number.isInteger(page) && page > 1 && { page }),
		...(name && { name }),
		...((search.series === "with" || search.series === "without") && {
			series: search.series,
		}),
		...(filter && { filter }),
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
	const entries = Object.entries(value).flatMap(([key, values]) =>
		Array.isArray(values) && values.length > 0
			? [[key, values.map(String)] as const]
			: [],
	);
	return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

export function seriesFields(
	description: ComponentTypeDescription,
): FieldDescription[] {
	return description.fields.filter(isSeriesCapable);
}

// The attribute shown without one in the URL: the first holding a series, else the
// first that can, each in the grid's rank order.
export function defaultAttribute(
	fields: readonly FieldDescription[],
	held: Readonly<Record<string, unknown>>,
): string | undefined {
	const rank = (field: FieldDescription) =>
		field.default_rank ?? Number.MAX_SAFE_INTEGER;
	const ranked = [...fields].sort((a, b) => rank(a) - rank(b));
	return (ranked.find((field) => held[field.name] !== undefined) ?? ranked[0])
		?.name;
}

export const filterKey = (value: unknown) =>
	value === undefined || value === null ? "" : String(value);

export interface FilterField {
	field: FieldDescription;
	// The keys the rows hold, in order, the unset key last.
	keys: string[];
}

// Every text and true/false input, references first, each with the values the rows
// hold; a field holding one value across every row filters nothing, so it is left out.
export function filterFields(
	description: ComponentTypeDescription,
	rows: readonly ComponentBody[],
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
		const keys = [...new Set(rows.map((row) => filterKey(row[field.name])))];
		if (keys.length < 2) {
			return [];
		}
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
	rows: readonly ComponentBody[],
	{ name, series, filter = {} }: SeriesSetSearch,
	fields: readonly FilterField[],
	held: Readonly<Record<string, unknown>>,
): ComponentBody[] {
	const part = name?.toLowerCase();
	const chosen = fields.flatMap(({ field }) => {
		const keys = filter[field.name];
		return keys === undefined ? [] : [[field.name, new Set(keys)] as const];
	});
	return rows.filter(
		(row) =>
			(part === undefined || row.name.toLowerCase().includes(part)) &&
			(series === undefined ||
				(series === "with") === (held[row.name] !== undefined)) &&
			chosen.every(([key, keys]) => keys.has(filterKey(row[key]))),
	);
}

export interface SetPage {
	page: number;
	pages: number;
	first: number;
	rows: ComponentBody[];
}

export function pageOf(matched: readonly ComponentBody[], asked = 1): SetPage {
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
