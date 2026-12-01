import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	type Draft,
	type DraftRow,
	overlayRows,
	type References,
} from "@/features/drafts/draft";
import type { MapData } from "@/features/map/map-reads";

export type MapSection = Exclude<keyof MapData, "version_id">;

export type MapReferences = Readonly<Record<MapSection, References>>;

/**
 * `key` is the component's selection identity: its saved name, or a create's own name.
 * `id` is a create's, which tells it from another component that later takes its name.
 */
export interface MapChange {
	status: "created" | "updated";
	key: string;
	id?: string;
}

/**
 * `map` is the draft as Save would leave it, on `base`'s version, but for series: it keeps
 * the saved means and ignores the draft's series edits. `changes` is keyed by the name
 * `map` draws; `removed` holds the saved names of the saved components the draft deletes,
 * to be found in `base`.
 */
export interface DraftMap {
	map: MapData;
	base: MapData;
	changes: Readonly<Record<MapSection, ReadonlyMap<string, MapChange>>>;
	removed: Readonly<Record<MapSection, readonly string[]>>;
}

type Kind = "number" | "text";

const COLUMNS: {
	[S in MapSection]: Record<Exclude<keyof MapData[S], "name" | "ports">, Kind>;
} = {
	buses: { x: "number", y: "number", carrier: "text", v_nom: "number" },
	lines: { bus0: "text", bus1: "text", s_nom: "number", length: "number" },
	transformers: { bus0: "text", bus1: "text", s_nom: "number" },
	links: { bus0: "text", bus1: "text", carrier: "text", p_nom: "number" },
	generators: { bus: "text", carrier: "text", p_nom: "number" },
	loads: { bus: "text", p_set: "number" },
	storage_units: { bus: "text", carrier: "text", p_nom: "number" },
	stores: { bus: "text", carrier: "text", e_nom: "number" },
	carriers: { color: "text", nice_name: "text" },
};

export const MAP_SECTIONS = Object.keys(COLUMNS) as MapSection[];

const EXTRA_PORT = /^bus(?:[2-9]|[1-9]\d+)$/;

type Section = {
	name: string[];
	ports?: Record<string, (string | null)[]>;
} & Record<string, unknown>;

// Save stores numeric text as the number it spells.
function asNumber(value: unknown) {
	const number =
		typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof number === "number" && Number.isFinite(number) ? number : null;
}

const asText = (value: unknown) => (typeof value === "string" ? value : null);

const asPort = (value: unknown) =>
	typeof value === "string" && value !== "" ? value : null;

// The order the map read answers names in, which `<` and `localeCompare` do not keep.
function byCodePoint(a: string, b: string): number {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const x = a.codePointAt(i) ?? 0;
		const y = b.codePointAt(i) ?? 0;
		if (x !== y) return x - y;
		if (x > 0xffff) i++;
	}
	return a.length - b.length;
}

const byPort = (a: string, b: string) =>
	a.length - b.length || byCodePoint(a, b);

function bodiesOf(
	section: MapSection,
	columns: Section,
	componentType: string,
): ComponentBody[] {
	const attributes = Object.keys(COLUMNS[section]);
	return columns.name.map((name, i) => {
		const body: ComponentBody = { component_type: componentType, name };
		for (const attribute of attributes)
			body[attribute] = (columns[attribute] as unknown[])[i] ?? null;
		for (const [port, values] of Object.entries(columns.ports ?? {})) {
			const value = values[i];
			if (value != null) body[port] = value;
		}
		return body;
	});
}

function columnsOf(
	section: MapSection,
	bodies: readonly ComponentBody[],
	ports: readonly string[],
): Section {
	const columns: Section = { name: bodies.map((body) => body.name) };
	for (const [attribute, kind] of Object.entries(COLUMNS[section]))
		columns[attribute] = bodies.map((body) =>
			kind === "number" ? asNumber(body[attribute]) : asText(body[attribute]),
		);
	if (section !== "links") return columns;
	const used = new Set([
		...ports,
		...bodies.flatMap((body) =>
			Object.keys(body).filter(
				(field) => EXTRA_PORT.test(field) && asPort(body[field]) !== null,
			),
		),
	]);
	columns.ports = Object.fromEntries(
		[...used]
			.sort(byPort)
			.map((port) => [port, bodies.map((body) => asPort(body[port]))]),
	);
	return columns;
}

/** An overlay needs references only for a draft that renames. */
export const renamesSaved = (draft: Draft) =>
	draft.entries.some((entry) => entry.op === "update" && "name" in entry.patch);

function reached(draft: Draft): (section: MapSection) => boolean {
	const renames = renamesSaved(draft);
	const types = new Set<string>();
	for (const entry of draft.entries) {
		types.add(entry.type);
		if (entry.op === "delete" && entry.cascade)
			for (const referrer of entry.referrers) types.add(referrer.type);
	}
	return (section) => renames || types.has(section);
}

function componentTypeOf(section: MapSection, references?: References) {
	for (const [componentType, token] of references?.tokens ?? [])
		if (token === section) return componentType;
	return section;
}

export function overlayMap(
	base: MapData,
	draft: Draft,
	references: MapReferences | undefined,
): DraftMap {
	const reaches = reached(draft);
	const map: Record<string, unknown> = { version_id: base.version_id };
	const changes: Record<string, ReadonlyMap<string, MapChange>> = {};
	const removed: Record<string, readonly string[]> = {};
	for (const section of MAP_SECTIONS) {
		const columns = base[section] as unknown as Section;
		if (!reaches(section)) {
			map[section] = columns;
			changes[section] = new Map();
			removed[section] = [];
			continue;
		}
		const componentType = componentTypeOf(section, references?.[section]);
		const rows = overlayRows(
			draft,
			section,
			componentType,
			bodiesOf(section, columns, componentType),
			references?.[section],
		);
		const kept: DraftRow[] = [];
		const changed = new Map<string, MapChange>();
		const gone: string[] = [];
		for (const row of rows) {
			if (row.status === "deleted") {
				if (row.saved !== undefined) gone.push(row.key);
				continue;
			}
			kept.push(row);
			if (row.status !== undefined)
				changed.set(row.body.name, {
					status: row.status,
					key: row.key,
					...(row.id === undefined ? {} : { id: row.id }),
				});
		}
		kept.sort((a, b) => byCodePoint(a.body.name, b.body.name));
		map[section] = columnsOf(
			section,
			kept.map((row) => row.body),
			Object.keys(columns.ports ?? {}),
		);
		changes[section] = changed;
		removed[section] = gone;
	}
	return {
		map: map as unknown as MapData,
		base,
		changes: changes as DraftMap["changes"],
		removed: removed as DraftMap["removed"],
	};
}

/**
 * Between a drawn name and the selection key: a create's own name, the saved name
 * otherwise. A key both a renamed saved component and a create hold selects the saved
 * one, as the inspector does. `drawnOf` is undefined for a key that is another
 * component's drawn name.
 */
export interface MapKeys {
	keyOf: (section: MapSection, drawn: string) => string;
	drawnOf: (section: MapSection, key: string) => string | undefined;
	created: (section: MapSection, drawn: string) => boolean;
	createId: (section: MapSection, drawn: string) => string | undefined;
}

const same = (_: MapSection, name: string) => name;

export const SAVED_KEYS: MapKeys = {
	keyOf: same,
	drawnOf: same,
	created: () => false,
	createId: () => undefined,
};

export function mapKeys(changes: DraftMap["changes"]): MapKeys {
	const drawn = new Map<MapSection, Map<string, string>>();
	for (const section of MAP_SECTIONS)
		for (const [name, change] of changes[section])
			if (change.key !== name) {
				const each = drawn.get(section) ?? new Map<string, string>();
				each.set(change.key, name);
				drawn.set(section, each);
			}
	return {
		keyOf: (section, name) => changes[section].get(name)?.key ?? name,
		drawnOf: (section, key) => {
			const name = drawn.get(section)?.get(key);
			if (name !== undefined) return name;
			const change = changes[section].get(key);
			return change === undefined || change.key === key ? key : undefined;
		},
		created: (section, name) =>
			changes[section].get(name)?.status === "created",
		createId: (section, name) => changes[section].get(name)?.id,
	};
}

/** By type, the saved names a draft deletes, cascades included. */
export type Struck = ReadonlyMap<string, ReadonlySet<string>>;

export function struckBy(draft: Draft): Struck {
	const struck = new Map<string, Set<string>>();
	const add = (type: string, name: string) => {
		const each = struck.get(type) ?? new Set<string>();
		each.add(name);
		struck.set(type, each);
	};
	for (const entry of draft.entries) {
		if (entry.op !== "delete") continue;
		add(entry.type, entry.name);
		if (entry.cascade)
			for (const referrer of entry.referrers) add(referrer.type, referrer.name);
	}
	return struck;
}
