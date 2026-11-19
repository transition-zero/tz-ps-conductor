export const BASEMAP_STYLE = {
	light: "https://tiles.openfreemap.org/styles/positron",
	dark: "https://tiles.openfreemap.org/styles/dark",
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

export const BUS_PX = 20;
// The size each glyph image is drawn at; a symbol's icon-size scales it from this.
export const GLYPH_PX = 20;
