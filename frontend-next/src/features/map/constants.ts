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
