import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkMapQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import {
	BASEMAP_DETAIL_MIN_ZOOM,
	type BASEMAP_INK,
	BASEMAP_LABELS,
	GLYPH_PX,
} from "@/features/map/constants";
import { GLYPHS } from "@/features/networks/constants";

type Position = [number, number];
type Feature<G, P> = { type: "Feature"; geometry: G; properties: P };
type Collection<G, P> = {
	type: "FeatureCollection";
	features: Feature<G, P>[];
};
type Point = { type: "Point"; coordinates: Position };

export function networkMapQueryOptions(
	project: string,
	name: string,
	version: string | undefined,
) {
	return getGetNetworkMapQueryOptions(
		project,
		name,
		version === undefined ? undefined : { version },
		{
			query: {
				retryOnMount: false,
				...(version === undefined
					? {}
					: { staleTime: "static" as const, gcTime: Number.POSITIVE_INFINITY }),
			},
		},
	);
}

export function fitPadding(width: number, height: number) {
	return {
		top: Math.min(90, height * 0.12),
		bottom: Math.min(60, height * 0.18),
		left: Math.min(120, width * 0.1),
		right: Math.min(120, width * 0.1),
	};
}

export function isPlausible(x: number | null, y: number | null) {
	const lon = x ?? 0;
	const lat = y ?? 0;
	return (
		lon >= -180 &&
		lon <= 180 &&
		lat >= -90 &&
		lat <= 90 &&
		!(lon === 0 && lat === 0)
	);
}

function collection<G, P>(features: Feature<G, P>[]): Collection<G, P> {
	return { type: "FeatureCollection", features };
}

function feature<G, P>(geometry: G, properties: P): Feature<G, P> {
	return { type: "Feature", geometry, properties };
}

export function drawNetwork(map: NetworkMap) {
	const at = new Map<string, Position>();
	map.buses.name.forEach((name, i) => {
		const x = map.buses.x[i] ?? null;
		const y = map.buses.y[i] ?? null;
		if (isPlausible(x, y)) at.set(name, [x ?? 0, y ?? 0]);
	});
	let bounds: [Position, Position] | null = null;
	for (const [x, y] of at.values()) {
		if (bounds === null) {
			bounds = [
				[x, y],
				[x, y],
			];
			continue;
		}
		const [low, high]: [Position, Position] = bounds;
		bounds = [
			[Math.min(low[0], x), Math.min(low[1], y)],
			[Math.max(high[0], x), Math.max(high[1], y)],
		];
	}

	return {
		bounds,
		hidden: map.buses.name.length - at.size,
		buses: collection(
			[...at].map(([name, coordinates]) =>
				feature<Point, { name: string }>(
					{ type: "Point", coordinates },
					{ name },
				),
			),
		),
	};
}

export function drawGlyph(id: string) {
	const [glyph = "", color = "", halo = ""] = id.split("|");
	const d = GLYPHS.get(glyph)?.d;
	if (d === undefined) return null;
	const ratio = 2;
	const box = GLYPH_PX + 4;
	const canvas = document.createElement("canvas");
	canvas.width = box * ratio;
	canvas.height = box * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.scale(ratio, ratio);
	context.translate(2, 2);
	context.scale(GLYPH_PX / 12, GLYPH_PX / 12);
	const path = new Path2D(d);
	context.lineJoin = "round";
	context.lineWidth = 1.4;
	context.strokeStyle = halo;
	context.stroke(path);
	context.fillStyle = color;
	context.fill(path);
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
	};
}

const LAND_COVER = new Set(["park", "landcover", "landuse"]);

export function quietBasemap(
	style: StyleSpecification,
	ink: (typeof BASEMAP_INK)[keyof typeof BASEMAP_INK],
): StyleSpecification {
	return {
		...style,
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
