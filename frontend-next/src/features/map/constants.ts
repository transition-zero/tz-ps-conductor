export const BASEMAP_STYLE = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
	// For bus names on the plain background drawn when the style fails.
	glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
};

// Drawn when the basemap fails: no tiles, but the fonts for bus names.
export const BASEMAP_FALLBACK = {
	version: 8 as const,
	glyphs: BASEMAP_STYLE.glyphs,
	sources: {},
	layers: [],
};

export const FIT_MAX_ZOOM = 8;
export const MAX_ZOOM = 14;
export const FIT_PADDING = { top: 90, bottom: 60, left: 120, right: 120 };

export const BUS_PX = 20;
// The size each glyph image is drawn at; a symbol's icon-size scales it from this.
export const GLYPH_PX = 20;
export const MARKER_PX = { min: 9, max: 20 };
export const BRANCH_PX = { min: 1, max: 2.5 };
export const PARALLEL_GAP_PX = 5;
export const BADGE_TEXT_PX = 9;

// Shapes the map draws that no component type has, on ComponentGlyph's 12-unit grid.
export const MAP_GLYPHS: Record<string, string> = {
	arrow: "M2.5 2 10.5 6 2.5 10z",
};
