import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import type { ExpressionSpecification } from "maplibre-gl";
import {
	BASEMAP_CAPITALS,
	BASEMAP_COUNTRY_TEXT_PX,
	BASEMAP_DETAIL_MIN_ZOOM,
	BASEMAP_DOT_PX,
	BASEMAP_FONT,
	type BASEMAP_INK,
	BASEMAP_LABELS,
	DOT_GRID,
	GLYPH_HALO,
	GLYPH_PX,
	MAP_FONT_BOLD,
	MAP_FONT_BOLD_FACES,
	MAP_GLYPHS,
} from "@/features/map/constants";
import { GLYPHS } from "@/features/networks/constants";

export function haloFor(pixel: Uint8ClampedArray) {
	const [r = 0, g = 0, b = 0] = [...pixel.subarray(0, 3)].map((channel) => {
		const c = channel / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return luminance > GLYPH_HALO.switchAt ? GLYPH_HALO.dark : GLYPH_HALO.light;
}

/**
 * Draws the map image a symbol layer names, or `null` for an unknown glyph. The id
 * is `glyph|fill|mode`, with an optional fourth part that replaces the halo the
 * fill would pick.
 * @example
 * drawGlyph("generator|#d29a2e|fill");
 * drawGlyph("ring|#3568d6|outline|#ffffff");
 */
export function drawGlyph(id: string) {
	const [glyph = "", color = "", mode, ring] = id.split("|");
	if (glyph === DOT_GRID.id) return drawDotGrid(color);
	const d =
		MAP_GLYPHS[glyph] ??
		GLYPHS.get(glyph)
			?.map((path) => path.d)
			.join("");
	if (d === undefined) return null;
	const ratio = 2;
	const box = GLYPH_PX + 6;
	const canvas = document.createElement("canvas");
	canvas.width = box * ratio;
	canvas.height = box * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.fillStyle = color;
	context.fillRect(0, 0, 1, 1);
	const halo = ring ?? haloFor(context.getImageData(0, 0, 1, 1).data);
	context.clearRect(0, 0, 1, 1);
	context.scale(ratio, ratio);
	context.translate(3, 3);
	context.scale(GLYPH_PX / 12, GLYPH_PX / 12);
	const path = new Path2D(d);
	context.lineJoin = "round";
	if (mode === "outline") {
		context.lineWidth = 2.6;
		context.strokeStyle = halo;
		context.stroke(path);
		context.lineWidth = 1.3;
		context.strokeStyle = color;
		context.stroke(path);
	} else {
		context.lineWidth = 1.4;
		context.strokeStyle = halo;
		context.stroke(path);
		context.fillStyle = color;
		context.fill(path);
	}
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
	};
}

function drawDotGrid(color: string) {
	const ratio = 2;
	const canvas = document.createElement("canvas");
	canvas.width = DOT_GRID.cellPx * ratio;
	canvas.height = DOT_GRID.cellPx * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.scale(ratio, ratio);
	context.fillStyle = color;
	context.beginPath();
	context.arc(
		DOT_GRID.cellPx / 2,
		DOT_GRID.cellPx / 2,
		DOT_GRID.dotPx,
		0,
		Math.PI * 2,
	);
	context.fill();
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
	};
}

const LAND_COVER = new Set(["park", "landcover", "landuse"]);

const COUNTRY_BORDER: ExpressionSpecification = [
	"all",
	["==", ["get", "admin_level"], 2],
	["!=", ["get", "maritime"], 1],
];

const CITY: ExpressionSpecification = ["==", ["get", "class"], "city"];
const CAPITAL: ExpressionSpecification = ["==", ["get", "capital"], 2];
const PLACE_FILTER = {
	capital: [
		"step",
		["zoom"],
		[
			"all",
			CITY,
			CAPITAL,
			["<=", ["to-number", ["get", "rank"], 99], BASEMAP_CAPITALS.majorRank],
		],
		BASEMAP_CAPITALS.allFromZoom,
		["all", CITY, CAPITAL],
	],
	city: ["all", CITY, ["!", CAPITAL]],
} satisfies Record<string, ExpressionSpecification>;

const LATIN_NAME: ExpressionSpecification = [
	"coalesce",
	["get", "name_en"],
	["get", "name:latin"],
	["get", "name"],
];

export function quietBasemap(
	style: StyleSpecification,
	ink: (typeof BASEMAP_INK)[keyof typeof BASEMAP_INK],
): StyleSpecification {
	const cityMaxZoom = style.layers.find(
		(layer) => BASEMAP_LABELS[layer.id] === "city",
	)?.maxzoom;
	return {
		...style,
		"font-faces": {
			...style["font-faces"],
			[MAP_FONT_BOLD]: MAP_FONT_BOLD_FACES,
		},
		layers: style.layers.flatMap((layer): LayerSpecification[] => {
			const from = "source-layer" in layer ? layer["source-layer"] : undefined;
			if (layer.type === "fill" && layer.id === DOT_GRID.id)
				return [
					{
						...layer,
						paint: { "fill-pattern": `${DOT_GRID.id}|${ink.dot}` },
					},
				];
			if (layer.type === "background")
				return [
					{ ...layer, paint: { ...layer.paint, "background-color": ink.land } },
				];
			if (layer.type === "fill" && from === "water")
				return [
					{ ...layer, paint: { ...layer.paint, "fill-color": ink.water } },
				];
			if (layer.type === "line" && from === "waterway")
				return [
					{ ...layer, paint: { ...layer.paint, "line-color": ink.water } },
				];
			if (layer.type === "line" && from === "boundary")
				return [
					{
						...layer,
						filter: layer.filter
							? ["all", layer.filter as ExpressionSpecification, COUNTRY_BORDER]
							: COUNTRY_BORDER,
						paint: {
							...layer.paint,
							"line-color": ink.border,
							"line-opacity": 1,
							"line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 6, 1.5],
						},
					},
				];
			if (layer.type === "fill" && LAND_COVER.has(from ?? "")) return [];
			if (layer.type === "line" && from === "transportation")
				return [
					{
						...layer,
						minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_DETAIL_MIN_ZOOM),
					},
				];
			if (layer.type !== "symbol") return [layer];
			const label = BASEMAP_LABELS[layer.id];
			if (label === undefined) return [];
			if (label === "country")
				return [
					{
						...layer,
						layout: {
							...layer.layout,
							"text-field": LATIN_NAME,
							"text-font": [BASEMAP_FONT],
							"text-transform": "uppercase",
							"text-letter-spacing": 0.08,
							"text-size": [
								"interpolate",
								["linear"],
								["zoom"],
								...BASEMAP_COUNTRY_TEXT_PX.flat(),
							],
						},
						paint: {
							...layer.paint,
							"text-color": ink.country,
							"text-halo-color": ink.halo,
							"text-halo-width": 1,
							"text-halo-blur": 0,
						},
					},
				];
			return [
				{
					...layer,
					filter: PLACE_FILTER[label],
					...(label === "capital" &&
						layer.maxzoom !== undefined &&
						cityMaxZoom !== undefined &&
						cityMaxZoom > layer.maxzoom && {
							maxzoom: cityMaxZoom,
						}),
					...(label === "city" && {
						minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_DETAIL_MIN_ZOOM),
					}),
					layout: {
						...layer.layout,
						"text-field": LATIN_NAME,
						"text-font": [BASEMAP_FONT],
						"text-transform": "none",
						"text-size": 12,
						"text-anchor": "right",
						"text-offset": [-0.4, 0],
						"icon-image": `ring|${ink.cityDot}|fill|${ink.cityDot}`,
						"icon-size": BASEMAP_DOT_PX / GLYPH_PX,
					},
					paint: {
						...layer.paint,
						"text-color": ink.city,
						"text-halo-color": ink.cityHalo,
						"text-halo-width": 1,
						"text-halo-blur": 0,
						"icon-opacity": 1,
					},
				},
			];
		}),
	};
}
