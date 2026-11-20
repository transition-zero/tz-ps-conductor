export const BASEMAP_STYLE = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
};

export const BASEMAP_INK = {
	light: {
		land: "#fafaf8",
		water: "#d4dadc",
		country: "#8a99a4",
		city: "#697b89",
		halo: "#fafaf8",
	},
	dark: {
		land: "#0e0e0e",
		water: "#2c353c",
		country: "#8a8a8a",
		city: "#b4bcc2",
		halo: "#0e0e0e",
	},
};

export const BASEMAP_LABELS: Record<string, "country" | "capital" | "city"> = {
	label_country_1: "country",
	label_country_2: "country",
	label_country_3: "country",
	place_country_major: "country",
	place_country_minor: "country",
	place_country_other: "country",
	label_city_capital: "capital",
	place_city_large: "capital",
	label_city: "city",
	place_city: "city",
};

export const BASEMAP_DETAIL_MIN_ZOOM = 7;

export const BASEMAP_FALLBACK = {
	version: 8 as const,
	sources: {},
	layers: [],
};

export const FIT_MAX_ZOOM = 8;
export const MAX_ZOOM = 14;

export const BUS_PX = 20;
export const GLYPH_PX = 20;
export const MARKER_PX = { min: 9, max: 20 };
export const BRANCH_PX = { min: 1, max: 2.5 };
export const PARALLEL_GAP_PX = 5;
export const BADGE_TEXT_PX = 9;
export const TRANSFORMER_PX = 16;
export const ARROW_PX = 13;

export const MAP_GLYPHS: Record<string, string> = {
	arrow: "M0 1.4 12 6 0 10.6z",
	ring: "M6 .6a5.4 5.4 0 1 1 0 10.8A5.4 5.4 0 1 1 6 .6z",
};

export const SMALL_NETWORK_BUSES = 60;
export const CLUSTER_RADIUS_PX = 52;
export const CLUSTER_MAX_ZOOM = 9;
export const FULL_SPACING_PX = 64;
export const DOT_PX = 10;
export const BUBBLE_PX = { min: 22, max: 64 };
export const BUBBLE_TEXT_PX = 12;
export const MERGED_PX = { min: 1, max: 4 };
export const BUBBLE_ZOOM_STEPS = 3;

export const HIT_PX = 12;
export const RING_PX = 3;
export const TOOLTIP_GAP_PX = 14;
export const LOAD_SHOWN_MW = 0.0005;
export const TOOLTIP_ROOM_PX = { component: 240, bubble: 220 };
export const TOOLTIP_ROWS = { several: 6, mix: 5, bubble: 3 };

export const MAP_TYPE_GLYPH = {
	buses: "node",
	lines: "line",
	links: "link",
	transformers: "transformer",
	generators: "generator",
	loads: "load",
	storage_units: "storage_unit",
	stores: "store",
} as const;
export type MapType = keyof typeof MAP_TYPE_GLYPH;

export type MapKind =
	| "buses"
	| "lines"
	| "links"
	| "transformers"
	| "generators"
	| "loads"
	| "storage_units"
	| "stores"
	| "names";
export const LEGEND_CARRIERS = 6;

export const MAP_TYPES = Object.keys(MAP_TYPE_GLYPH) as MapType[];
export const TABLE_PX = { default: 260, min: 56, close: 180 };
export const TABLE_MAX = "75vh";
export const MAP_MIN_PX = 160;
export const PILL =
	"pointer-events-auto inline-flex h-9 items-center gap-2 rounded-full border border-border-strong bg-card text-sm shadow-float";
export const DIM = { tab: 0.35, filter: 0.15 };
