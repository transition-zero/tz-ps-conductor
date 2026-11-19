export const BASEMAP_STYLE = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
};

// Drawn when the basemap fails. With no glyphs URL, MapLibre draws bus names in the
// browser's own fonts rather than fetching them.
export const BASEMAP_FALLBACK = {
	version: 8 as const,
	sources: {},
	layers: [],
};

export const FIT_MAX_ZOOM = 8;
export const MAX_ZOOM = 14;

export const BUS_PX = 20;
// The size each glyph image is drawn at; a symbol's icon-size scales it from this.
export const GLYPH_PX = 20;
export const MARKER_PX = { min: 9, max: 20 };
export const BRANCH_PX = { min: 1, max: 2.5 };
export const PARALLEL_GAP_PX = 5;
export const BADGE_TEXT_PX = 9;
export const TRANSFORMER_PX = 16;
export const ARROW_PX = 13;

// Shapes the map draws that no component type has, on ComponentGlyph's 12-unit grid.
export const MAP_GLYPHS: Record<string, string> = {
	arrow: "M0 1.4 12 6 0 10.6z",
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

// The width a line is hovered across, however thin it is drawn.
export const HIT_PX = 12;
export const TOOLTIP_GAP_PX = 14;
// Room kept for the tooltip at the pane's right edge.
export const TOOLTIP_ROOM_PX = { component: 240, bubble: 220 };
export const TOOLTIP_ROWS = { several: 6, mix: 5, bubble: 3 };

// What Show on map toggles, in the component table's tab order.
export const MAP_KINDS = [
	"buses",
	"lines",
	"links",
	"transformers",
	"generators",
	"loads",
	"storage_units",
	"stores",
	"names",
] as const;
export type MapKind = (typeof MAP_KINDS)[number];
export const LEGEND_CARRIERS = 6;
