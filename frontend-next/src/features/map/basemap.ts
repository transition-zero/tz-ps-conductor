import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import {
	BADGE_PX,
	BASEMAP_DETAIL_MIN_ZOOM,
	type BASEMAP_INK,
	BASEMAP_LABELS,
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
	const d = MAP_GLYPHS[glyph] ?? GLYPHS.get(glyph)?.d;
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

// The 2 px between the end caps stretch, so icon-text-fit widens the disc into a pill.
export function drawBadge(color: string) {
	const ratio = 2;
	const width = BADGE_PX + 2;
	const canvas = document.createElement("canvas");
	canvas.width = width * ratio;
	canvas.height = BADGE_PX * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.scale(ratio, ratio);
	context.fillStyle = color;
	context.beginPath();
	context.roundRect(0, 0, width, BADGE_PX, BADGE_PX / 2);
	context.fill();
	const middle = (BADGE_PX / 2) * ratio;
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
		stretchX: [[middle, middle + 2 * ratio]] as [number, number][],
		content: [0, 0, canvas.width, canvas.height] as [
			number,
			number,
			number,
			number,
		],
	};
}

const LAND_COVER = new Set(["park", "landcover", "landuse"]);

export function quietBasemap(
	style: StyleSpecification,
	ink: (typeof BASEMAP_INK)[keyof typeof BASEMAP_INK],
): StyleSpecification {
	return {
		...style,
		"font-faces": {
			...style["font-faces"],
			[MAP_FONT_BOLD]: MAP_FONT_BOLD_FACES,
		},
		layers: style.layers.flatMap((layer): LayerSpecification[] => {
			const from = "source-layer" in layer ? layer["source-layer"] : undefined;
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
			return [
				{
					...layer,
					...(label === "city" && {
						minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_DETAIL_MIN_ZOOM),
					}),
					layout: {
						...layer.layout,
						"text-field": [
							"coalesce",
							["get", "name_en"],
							["get", "name:latin"],
							["get", "name"],
						],
						"text-font": ["Noto Sans Regular"],
						...(label === "country"
							? {
									"text-transform": "uppercase",
									"text-letter-spacing": 0.08,
									"text-size": 11,
								}
							: { "text-transform": "none", "text-size": 12 }),
					},
					paint: {
						...layer.paint,
						"text-color": label === "country" ? ink.country : ink.city,
						"text-halo-color": ink.halo,
						"text-halo-width": 1,
						"text-halo-blur": 0,
					},
				},
			];
		}),
	};
}
