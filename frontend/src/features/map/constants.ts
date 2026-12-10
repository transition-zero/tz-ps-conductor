import figtreeLatinBold from "@fontsource/figtree/files/figtree-latin-700-normal.woff2?url";
import figtreeLatinExtBold from "@fontsource/figtree/files/figtree-latin-ext-700-normal.woff2?url";

export const BASEMAP_STYLE = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
};

export const BASEMAP_INK = {
	light: {
		land: "#fafaf8",
		water: "#d4dadc",
		border: "#ebd6d8",
		country: "#8a99a4",
		city: "#697b89",
		cityDot: "#444444",
		halo: "#fafaf8",
		cityHalo: "#fafaf8",
		dot: "rgb(0 0 0 / 0.07)",
	},
	dark: {
		land: "#0e0e0e",
		water: "#2c353c",
		border: "#606060",
		country: "#8a8a8a",
		city: "#afc2d9",
		cityDot: "#444444",
		halo: "#0e0e0e",
		cityHalo: "#222222",
		dot: "rgb(255 255 255 / 0.055)",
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
export const BASEMAP_CAPITALS = { majorRank: 2, allFromZoom: 6 };
export const BASEMAP_DOT_PX = 5;
export const BASEMAP_COUNTRY_TEXT_PX: [number, number][] = [
	[3, 11],
	[6, 14],
];
export const BASEMAP_FONT = "Noto Sans Bold";

const LATIN = [
	"U+0000-00FF",
	"U+0131",
	"U+0152-0153",
	"U+02BB-02BC",
	"U+02C6",
	"U+02DA",
	"U+02DC",
	"U+0304",
	"U+0308",
	"U+0329",
	"U+2000-206F",
	"U+20AC",
	"U+2122",
	"U+2191",
	"U+2193",
	"U+2212",
	"U+2215",
	"U+FEFF",
	"U+FFFD",
];

const LATIN_EXT = [
	"U+0100-02BA",
	"U+02BD-02C5",
	"U+02C7-02CC",
	"U+02CE-02D7",
	"U+02DD-02FF",
	"U+1D00-1DBF",
	"U+1E00-1E9F",
	"U+1EF2-1EFF",
	"U+2020",
	"U+20A0-20AB",
	"U+20AD-20C0",
	"U+2113",
	"U+2C60-2C7F",
	"U+A720-A7FF",
];

export const MAP_FONT_BOLD = "Figtree Bold";

export const MAP_FONT_BOLD_FACES = [
	{ url: figtreeLatinBold, "unicode-range": LATIN },
	{ url: figtreeLatinExtBold, "unicode-range": LATIN_EXT },
];

export const DOT_GRID = { id: "dot-grid", cellPx: 16, dotPx: 1 };

// A fill, not a background: MapLibre asks the missing-image resolver only for a fill's pattern.
export const BASEMAP_FALLBACK = {
	version: 8 as const,
	sources: {
		[DOT_GRID.id]: {
			type: "geojson" as const,
			data: {
				type: "Polygon" as const,
				coordinates: [
					[
						[-180, -85],
						[180, -85],
						[180, 85],
						[-180, 85],
						[-180, -85],
					],
				],
			},
		},
	},
	layers: [
		{
			id: DOT_GRID.id,
			type: "fill" as const,
			source: DOT_GRID.id,
			paint: { "fill-pattern": DOT_GRID.id },
		},
	],
};

export const FIT_MAX_ZOOM = 8;
// MapLibre draws one world 512 pixels wide at zoom 0, whatever size the tiles are.
export const WORLD_PX = 512;
// setMinZoom throws below this.
export const MAPLIBRE_MIN_ZOOM = -2;
export const FLY_DURATION_MS = 450;
export const MAX_ZOOM = 14;

export const GLYPH_HALO = {
	light: "#ffffff",
	dark: "#1c1917",
	switchAt: 0.2,
};

export const HOVER_OPACITY = 0.5;

export const BUS_PX = 29;
export const GROW_BY_ZOOM = [
	{ zoom: 7, size: 1, spread: 1 },
	{ zoom: 12, size: 1.6, spread: 2.2 },
];
export const GLYPH_PX = 20;
export const MARKER_PX = { min: 9, max: 20 };
export const BRANCH_PX = { min: 1, max: 2.5 };
export const PARALLEL_GAP_PX = 5;
export const LINK_DASH_PX = { on: 5, off: 4 };
export const GHOST_DASH_PX = { on: 1, off: 4 };
export const GHOST_OPACITY = 0.5;
export const MARKED_LINE_OPACITY = 0.9;
export const MARKED_CASING_OPACITY = 0.6;
export const TRANSFORMER_PX = 16;
export const ARROW_PX = 13;

export const MAP_GLYPHS: Record<string, string> = {
	arrow: "M0 1.4 12 6 0 10.6z",
	ring: "M6 .6a5.4 5.4 0 1 1 0 10.8A5.4 5.4 0 1 1 6 .6z",
};

export const CLUSTER_RADIUS_PX = 52;
export const CLUSTER_MAX_ZOOM = 9;
export const FULL_SPACING_PX = 64;
export const DOT_PX_BY_ZOOM: [number, number][] = [
	[6, 7],
	[7, 12],
	[8, 14],
];
export const DOT_RING_PX = 1.5;
export const BUBBLE_PX = { min: 22, max: 64 };
export const BUBBLE_TEXT_PX = 12;
export const BUBBLE_CHAR_PX = 7;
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
	"pointer-events-auto inline-flex h-9 items-center gap-2 rounded-full border border-border-strong bg-raised text-sm shadow-float";
export const DIM = { tab: 0.35, filter: 0.15 };

/** Dash steps that move a dot one unit long every four along a line, half a unit a step. */
export const DOT_STEPS = Array.from({ length: 8 }, (_, step) => {
	const at = step / 2;
	return at + 1 <= 4 ? [0, at, 1, 3 - at] : [at - 3, 3, 4 - at];
});
