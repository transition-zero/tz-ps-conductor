import { getGetComponentColumnsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import {
	type ComponentColumns,
	type ComponentTypeColumns,
	SeriesAggregate,
} from "@tz-ps-conductor/sdk/generated/model";
import type { MapType } from "@/features/map/constants";

/**
 * The attributes the map draws, one entry per component type it reads. The API decides
 * none of this: the whole list becomes one columns request, and a `number` attribute a
 * network holds as a series takes its mean from the aggregates the same read answers.
 */
const MAP_LAYERS = [
	{ type: "buses", numbers: ["x", "y", "v_nom"], texts: ["carrier"] },
	{ type: "lines", numbers: ["s_nom", "length"], texts: ["bus0", "bus1"] },
	{ type: "transformers", numbers: ["s_nom"], texts: ["bus0", "bus1"] },
	{
		type: "links",
		numbers: ["p_nom"],
		texts: ["bus0", "bus1", "carrier"],
		portFamily: "bus",
	},
	{ type: "generators", numbers: ["p_nom"], texts: ["bus", "carrier"] },
	{ type: "loads", numbers: ["p_set"], texts: ["bus"] },
	{ type: "storage_units", numbers: ["p_nom"], texts: ["bus", "carrier"] },
	{ type: "stores", numbers: ["e_nom"], texts: ["bus", "carrier"] },
	{ type: "carriers", numbers: [], texts: ["color", "nice_name"] },
] as const satisfies readonly MapLayer[];

type MapLayer = {
	type: MapType | "carriers";
	numbers: readonly string[];
	texts: readonly string[];
	portFamily?: string;
};

type MapToken = (typeof MAP_LAYERS)[number]["type"];

type Numbers = (number | null)[];
type Texts = (string | null)[];

/** What `drawNetwork` reads: one column per attribute, in the order of `name`. */
export type MapData = {
	version_id: string;
	buses: {
		name: string[];
		x: Numbers;
		y: Numbers;
		carrier: Texts;
		v_nom: Numbers;
	};
	lines: {
		name: string[];
		bus0: Texts;
		bus1: Texts;
		s_nom: Numbers;
		length: Numbers;
	};
	transformers: { name: string[]; bus0: Texts; bus1: Texts; s_nom: Numbers };
	links: {
		name: string[];
		bus0: Texts;
		bus1: Texts;
		carrier: Texts;
		p_nom: Numbers;
		ports: Record<string, Texts>;
	};
	generators: { name: string[]; bus: Texts; carrier: Texts; p_nom: Numbers };
	loads: { name: string[]; bus: Texts; p_set: Numbers };
	storage_units: { name: string[]; bus: Texts; carrier: Texts; p_nom: Numbers };
	stores: { name: string[]; bus: Texts; carrier: Texts; e_nom: Numbers };
	carriers: { name: string[]; color: Texts; nice_name: Texts };
};

const PORT_FAMILIES: string[] = (MAP_LAYERS as readonly MapLayer[]).flatMap(
	(layer) =>
		layer.portFamily === undefined ? [] : [`${layer.type}.${layer.portFamily}`],
);

const EMPTY_SECTION: ComponentTypeColumns = { name: [], columns: {}, total: 0 };

function isNamedByTheLayer(token: MapToken, attribute: string): boolean {
	const layer: MapLayer | undefined = (MAP_LAYERS as readonly MapLayer[]).find(
		(held) => held.type === token,
	);
	return layer === undefined
		? false
		: [...layer.numbers, ...layer.texts].includes(attribute);
}

/** Every type, attribute, port family and aggregate the map draws, as one request. */
export function mapColumnsParams(version: string | undefined) {
	return {
		type: MAP_LAYERS.map((layer) => layer.type),
		attribute: MAP_LAYERS.flatMap((layer) =>
			[...layer.numbers, ...layer.texts].map(
				(attribute) => `${layer.type}.${attribute}`,
			),
		),
		port_family: PORT_FAMILIES,
		aggregate: [SeriesAggregate.mean],
		...(version === undefined ? {} : { version }),
	};
}

/**
 * The map's one read, answered as the drawing reads it: `select` parses the columns, so a
 * caller holds a `MapData` and never the body.
 */
export function networkMapQueryOptions(
	project: string,
	name: string,
	version: string | undefined,
) {
	return getGetComponentColumnsQueryOptions<MapData>(
		project,
		name,
		mapColumnsParams(version),
		{
			query: {
				select: buildMapData,
				retryOnMount: false,
				...(version === undefined
					? {}
					: { staleTime: "static" as const, gcTime: Number.POSITIVE_INFINITY }),
			},
		},
	);
}

type Reader = {
	names: (token: MapToken) => string[];
	numbers: (token: MapToken, attribute: string) => Numbers;
	texts: (token: MapToken, attribute: string) => Texts;
	ports: (token: MapToken) => Record<string, Texts>;
};

function buildReader(read: ComponentColumns): Reader {
	const section = (token: MapToken) => read.types[token] ?? EMPTY_SECTION;
	const column = (token: MapToken, attribute: string) =>
		section(token).columns[attribute] ?? [];
	const text = (token: MapToken, attribute: string, index: number) => {
		const value = column(token, attribute)[index];
		return typeof value === "string" ? value : null;
	};
	return {
		names: (token) => section(token).name,
		numbers: (token, attribute) => {
			const held = column(token, attribute);
			// A component name is the user's, so a plain object would answer a name such
			// as "constructor" with an inherited function.
			const means = new Map(
				Object.entries(read.aggregates?.mean?.[token]?.[attribute] ?? {}),
			);
			return section(token).name.map((name, index) => {
				const value = held[index];
				return typeof value === "number" ? value : (means.get(name) ?? null);
			});
		},
		texts: (token, attribute) =>
			section(token).name.map((_, index) => text(token, attribute, index)),
		// The read answers a port family's members as its framework declares them, so
		// every column the layer did not name is one. The names come from MAP_LAYERS and
		// not from a list here, because a column the map draws itself would otherwise
		// read as a port: a carrier named after a bus would draw a link to that bus.
		ports: (token) =>
			Object.fromEntries(
				Object.keys(section(token).columns)
					.filter((key) => !isNamedByTheLayer(token, key))
					.map((key) => [
						key,
						section(token).name.map((_, index) => text(token, key, index)),
					]),
			),
	};
}

/** The read's sections and the mean of each series among them, as one map to draw. */
export function buildMapData(read: ComponentColumns): MapData {
	const column = buildReader(read);
	return {
		version_id: read.version_id,
		buses: {
			name: column.names("buses"),
			x: column.numbers("buses", "x"),
			y: column.numbers("buses", "y"),
			carrier: column.texts("buses", "carrier"),
			v_nom: column.numbers("buses", "v_nom"),
		},
		lines: {
			name: column.names("lines"),
			bus0: column.texts("lines", "bus0"),
			bus1: column.texts("lines", "bus1"),
			s_nom: column.numbers("lines", "s_nom"),
			length: column.numbers("lines", "length"),
		},
		transformers: {
			name: column.names("transformers"),
			bus0: column.texts("transformers", "bus0"),
			bus1: column.texts("transformers", "bus1"),
			s_nom: column.numbers("transformers", "s_nom"),
		},
		links: {
			name: column.names("links"),
			bus0: column.texts("links", "bus0"),
			bus1: column.texts("links", "bus1"),
			carrier: column.texts("links", "carrier"),
			p_nom: column.numbers("links", "p_nom"),
			ports: column.ports("links"),
		},
		generators: {
			name: column.names("generators"),
			bus: column.texts("generators", "bus"),
			carrier: column.texts("generators", "carrier"),
			p_nom: column.numbers("generators", "p_nom"),
		},
		loads: {
			name: column.names("loads"),
			bus: column.texts("loads", "bus"),
			p_set: column.numbers("loads", "p_set"),
		},
		storage_units: {
			name: column.names("storage_units"),
			bus: column.texts("storage_units", "bus"),
			carrier: column.texts("storage_units", "carrier"),
			p_nom: column.numbers("storage_units", "p_nom"),
		},
		stores: {
			name: column.names("stores"),
			bus: column.texts("stores", "bus"),
			carrier: column.texts("stores", "carrier"),
			e_nom: column.numbers("stores", "e_nom"),
		},
		carriers: {
			name: column.names("carriers"),
			color: column.texts("carriers", "color"),
			nice_name: column.texts("carriers", "nice_name"),
		},
	};
}
