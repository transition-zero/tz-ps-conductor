import { Layer, Source } from "@vis.gl/react-maplibre";
import type {
	CircleLayerSpecification,
	ExpressionSpecification,
	SymbolLayerSpecification,
} from "maplibre-gl";
import { memo } from "react";
import {
	ARROW_PX,
	BUBBLE_TEXT_PX,
	BUS_PX,
	DOT_PX_BY_ZOOM,
	DOT_RING_PX,
	DOT_STEPS,
	GHOST_DASH_PX,
	GHOST_OPACITY,
	GLYPH_PX,
	GROW_BY_ZOOM,
	HIT_PX,
	HOVER_OPACITY,
	LINK_DASH_PX,
	MAP_FONT_BOLD,
	MARKED_CASING_OPACITY,
	MARKED_LINE_OPACITY,
	RING_PX,
	TRANSFORMER_PX,
} from "@/features/map/constants";
import type { drawZoom } from "@/features/map/draw-zoom";
import type { Collection, Point } from "@/features/map/geojson";
import { LAYER } from "@/features/map/map-hits";
import type { BranchSymbol } from "@/features/map/network";

export type MapInk = {
	foreground: string;
	halo: string;
	muted: string;
	border: string;
	bus: string;
	link: string;
	transformer: string;
	generator: string;
	load: string;
	storageUnit: string;
	store: string;
	selected: string;
	draft: string;
};

const SELECTED: ExpressionSpecification = ["get", "selected"];
const FADE: ExpressionSpecification = ["get", "fade"];
const HIGHLIGHT_FADE: ExpressionSpecification = [
	"case",
	["get", "selected"],
	1,
	FADE,
];
const NOT_SELECTED: ExpressionSpecification = ["!", SELECTED];
const MARKED: ExpressionSpecification = ["==", ["get", "marked"], true];
const KEPT: ExpressionSpecification = ["get", "kept"];
const NOT_KEPT: ExpressionSpecification = ["!", KEPT];
const ON_TOP: ExpressionSpecification = ["any", KEPT, SELECTED];
const COLOURED: ExpressionSpecification = ["has", "colour"];
const RESULT_WIDTH: ExpressionSpecification = ["get", "resultWidth"];

const DOTS_PX = 3;

const FONT = [MAP_FONT_BOLD, "Noto Sans Bold"];
const DOT_LABEL_TEXT_PX = 11;

const byZoom = (size: (px: number) => number): ExpressionSpecification =>
	[
		"interpolate",
		["linear"],
		["zoom"],
		...DOT_PX_BY_ZOOM.flatMap(([zoom, px]) => [zoom, size(px)]),
	] as ExpressionSpecification;

const grow = (
	at: (stop: (typeof GROW_BY_ZOOM)[number]) => unknown,
): ExpressionSpecification =>
	[
		"interpolate",
		["linear"],
		["zoom"],
		...GROW_BY_ZOOM.flatMap((stop) => [stop.zoom, at(stop)]),
	] as ExpressionSpecification;

// An icon offset is in icon units, which icon-size already scales; this scales it on to spread.
const spreadOffset = (x: string, y: string) =>
	grow(({ size, spread }) => [
		"semiliteral",
		[
			["*", spread / size, ["number", ["get", x]]],
			["*", spread / size, ["number", ["get", y]]],
		],
	]);

const dashes = (
	{ on, off }: { on: number; off: number },
	width: ExpressionSpecification = ["get", "width"],
) =>
	[
		"semiliteral",
		[
			["/", on, width],
			["/", off, width],
		],
	] as ExpressionSpecification;

const valueAt = (stops: [number, number][], zoom: number) => {
	const below = stops.filter(([z]) => z <= zoom).at(-1);
	const above = stops.find(([z]) => z > zoom);
	if (!below || !above) return (below ?? above)?.[1] ?? 0;
	const [[z0, v0], [z1, v1]] = [below, above];
	return v0 + ((v1 - v0) * (zoom - z0)) / (z1 - z0);
};

export const MapLayers = memo(function MapLayers({
	drawn,
	ink,
	hovered,
	results,
}: {
	drawn: ReturnType<typeof drawZoom> & {
		arrows?: Collection<Point, BranchSymbol>;
	};
	hovered: { layer: string; properties: Record<string, unknown> } | null;
	ink: MapInk;
	results?: { dots: boolean };
}) {
	const fill = (glyph: string, color: string) => `${glyph}|${color}|fill`;
	// A colour a map card gives a feature, or the one the map tab draws it in.
	const colourOr = (colour: string): ExpressionSpecification | string =>
		results ? ["coalesce", ["get", "colour"], colour] : colour;
	const hoverOn = (
		layers: string[],
		keys: string[],
	): ExpressionSpecification | boolean =>
		hovered !== null && layers.includes(hovered.layer)
			? [
					"all",
					...keys.map(
						(key): ExpressionSpecification => [
							"==",
							["get", key],
							hovered.properties[key] as string | number,
						],
					),
				]
			: false;
	const hoveredBranch = hoverOn(["branch-hits"], ["name", "type"]);
	const hoveredLink = hoverOn(["link-hits"], ["name"]);
	const hoveredBus = hoverOn(["buses", "bus-dots"], ["name"]);
	const hoveredBubble = hoverOn(["bubbles"], ["id"]);
	const lit: ExpressionSpecification = ["case", SELECTED, 1, HOVER_OPACITY];
	const markerLayout: SymbolLayerSpecification["layout"] = {
		"icon-image": [
			"concat",
			["get", "glyph"],
			"|",
			[
				"coalesce",
				["get", "color"],
				[
					"match",
					["get", "glyph"],
					"generator",
					ink.generator,
					"load",
					ink.load,
					["case", ["get", "outline"], ink.store, ink.storageUnit],
				],
			],
			"|",
			["case", ["get", "outline"], "outline", "fill"],
			["case", SELECTED, `|${ink.selected}`, ""],
		],
		"icon-size": grow(({ size }) => ["*", size / GLYPH_PX, ["get", "size"]]),
		"icon-offset": spreadOffset("offsetXInIconUnits", "offsetYInIconUnits"),
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
	};
	const ringLayout = (
		image: string | ExpressionSpecification,
	): SymbolLayerSpecification["layout"] => ({
		"icon-image": image,
		"icon-size": grow(({ size }) => [
			"*",
			size / GLYPH_PX,
			["+", ["get", "size"], RING_PX * 2],
		]),
		"icon-offset": spreadOffset("ringXInIconUnits", "ringYInIconUnits"),
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
	});
	const markRing = ringLayout(`ring|${ink.draft}|outline|${ink.halo}`);
	const transformerLayout: SymbolLayerSpecification["layout"] = {
		"icon-image": fill("transformer", ink.transformer),
		"icon-size": TRANSFORMER_PX / GLYPH_PX,
		"icon-offset": [
			"semiliteral",
			[
				["number", ["get", "offsetXInIconUnits"]],
				["number", ["get", "offsetYInIconUnits"]],
			],
		],
		"icon-rotation-alignment": "viewport",
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
	};
	const arrowLayout: SymbolLayerSpecification["layout"] = {
		"icon-image": fill("arrow", ink.link),
		"icon-size": ARROW_PX / GLYPH_PX,
		"icon-rotate": ["get", "rotate"],
		"icon-offset": [
			"semiliteral",
			[
				["number", ["get", "offsetXInIconUnits"]],
				["number", ["get", "offsetYInIconUnits"]],
			],
		],
		"icon-rotation-alignment": "map",
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
	};
	const dotPaint: CircleLayerSpecification["paint"] = {
		"circle-radius": byZoom((px) => px / 2),
		"circle-color": ["case", MARKED, ink.draft, colourOr(ink.muted)],
		"circle-stroke-color": ink.halo,
		"circle-stroke-width": DOT_RING_PX,
		"circle-opacity": FADE,
		"circle-stroke-opacity": FADE,
	};
	const dotLabelLayout: SymbolLayerSpecification["layout"] = {
		"text-field": ["get", "label"],
		"text-font": FONT,
		"text-size": DOT_LABEL_TEXT_PX,
		"text-variable-anchor": ["top", "bottom", "left", "right"],
		"text-radial-offset": byZoom(
			(px) => (px / 2 + DOT_RING_PX) / DOT_LABEL_TEXT_PX,
		),
		"text-allow-overlap": true,
	};
	const labelPaint: SymbolLayerSpecification["paint"] = {
		"text-color": ink.foreground,
		"text-halo-color": ink.halo,
		"text-halo-width": 1.5,
		"text-opacity": FADE,
	};
	const busRingRadius = [
		"interpolate",
		["linear"],
		["zoom"],
		...[
			...new Set([
				...DOT_PX_BY_ZOOM.map(([zoom]) => zoom),
				...GROW_BY_ZOOM.map((stop) => stop.zoom),
			]),
		]
			.sort((a, b) => a - b)
			.flatMap((zoom) => [
				zoom,
				[
					"case",
					["get", "full"],
					(valueAt(
						GROW_BY_ZOOM.map((stop) => [stop.zoom, stop.size]),
						zoom,
					) *
						BUS_PX) /
						2 +
						RING_PX,
					valueAt(DOT_PX_BY_ZOOM, zoom) / 2 + RING_PX,
				],
			]),
	] as ExpressionSpecification;
	const busSize = grow(({ size }) => (size * BUS_PX) / GLYPH_PX);
	const busLayout: SymbolLayerSpecification["layout"] = {
		"icon-image": [
			"case",
			MARKED,
			fill("node", ink.draft),
			...(results
				? [COLOURED, ["concat", "node|", ["get", "colour"], "|fill"]]
				: []),
			fill("node", ink.bus),
		] as ExpressionSpecification,
		"icon-size": busSize,
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
		"text-field": ["get", "label"],
		"text-font": FONT,
		"text-size": 11,
		"text-anchor": "top",
		"text-offset": grow(({ size }) => [
			"literal",
			[0, (0.9 * size * BUS_PX) / GLYPH_PX],
		]),
		"text-optional": true,
	};
	const busPaint: SymbolLayerSpecification["paint"] = {
		"icon-opacity": ["case", ["get", "shown"], FADE, 0],
		...labelPaint,
	};
	return (
		<>
			<Source id="ghost-branches" type="geojson" data={drawn.ghostBranches}>
				<Layer
					id={LAYER["ghost-branches"]}
					type="line"
					layout={{ "line-cap": "round", "line-join": "round" }}
					paint={{
						"line-color": ink.muted,
						"line-opacity": ["*", GHOST_OPACITY, FADE],
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
						"line-dasharray": dashes(GHOST_DASH_PX),
					}}
				/>
			</Source>
			<Source id="ghost-buses" type="geojson" data={drawn.ghostBuses}>
				<Layer
					id={LAYER["ghost-buses"]}
					type="symbol"
					layout={{
						"icon-image": `node|${ink.muted}|outline`,
						"icon-size": grow(
							({ size }) => (size * BUS_PX + 2 * RING_PX) / GLYPH_PX,
						),
						"icon-allow-overlap": true,
						"icon-ignore-placement": true,
					}}
					paint={{ "icon-opacity": ["*", GHOST_OPACITY, FADE] }}
				/>
			</Source>
			<Source id="ghost-markers" type="geojson" data={drawn.ghostMarkers}>
				<Layer
					id={LAYER["ghost-markers"]}
					type="symbol"
					layout={ringLayout([
						"concat",
						["get", "glyph"],
						`|${ink.muted}|outline`,
					])}
					paint={{ "icon-opacity": ["*", GHOST_OPACITY, FADE] }}
				/>
			</Source>
			<Source id="merged" type="geojson" data={drawn.merged}>
				<Layer
					id={LAYER["merged-lines"]}
					type="line"
					layout={{ "line-cap": "round" }}
					paint={{
						"line-color": colourOr(ink.muted),
						"line-opacity": results
							? ["*", ["case", COLOURED, 1, 0.4], FADE]
							: ["*", 0.4, FADE],
						"line-width": results
							? ["case", COLOURED, RESULT_WIDTH, ["get", "width"]]
							: ["get", "width"],
					}}
				/>
				<Layer
					id={LAYER["merged-hits"]}
					type="line"
					paint={{ "line-opacity": 0, "line-width": HIT_PX }}
				/>
			</Source>
			<Source id="branches" type="geojson" data={drawn.branches}>
				<Layer
					id={LAYER["branch-lines"]}
					type="line"
					layout={{ "line-cap": "round", "line-join": "round" }}
					paint={{
						"line-color": ["case", MARKED, ink.draft, ink.foreground],
						"line-opacity": [
							"case",
							SELECTED,
							0,
							["*", ["case", MARKED, MARKED_LINE_OPACITY, 0.32], FADE],
						],
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
				<Layer
					id={LAYER["branch-hits"]}
					type="line"
					paint={{
						"line-opacity": 0,
						"line-width": HIT_PX,
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
				{/* Each result layer stays a direct child of the Source it reads, not in a fragment or outside it, or it can be added above the buses. */}
				{results && (
					<Layer
						id={LAYER["result-casings"]}
						type="line"
						filter={COLOURED}
						layout={{ "line-cap": "round", "line-join": "round" }}
						paint={{
							"line-color": ink.foreground,
							"line-opacity": ["*", 0.3, FADE],
							"line-width": ["+", RESULT_WIDTH, 2],
							"line-offset": ["get", "offsetInPixels"],
						}}
					/>
				)}
				{results && (
					<Layer
						id={LAYER["result-lines"]}
						type="line"
						filter={COLOURED}
						layout={{ "line-cap": "round", "line-join": "round" }}
						paint={{
							"line-color": ["get", "colour"],
							"line-opacity": FADE,
							"line-width": RESULT_WIDTH,
							"line-offset": ["get", "offsetInPixels"],
						}}
					/>
				)}
				{/* Mounted with the card's other layers and hidden, so they keep their place below the buses. */}
				{results &&
					([1, -1] as const).map((direction) => (
						<Layer
							key={direction}
							id={
								direction > 0
									? LAYER["flow-dots-forward"]
									: LAYER["flow-dots-backward"]
							}
							type="line"
							filter={["==", ["get", "direction"], direction]}
							layout={{ visibility: results.dots ? "visible" : "none" }}
							paint={{
								"line-color": ink.halo,
								"line-opacity": ["*", 0.9, FADE],
								"line-width": DOTS_PX,
								"line-offset": ["get", "offsetInPixels"],
								"line-dasharray": DOT_STEPS[0],
							}}
						/>
					))}
			</Source>
			<Source id="links" type="geojson" data={drawn.links}>
				<Layer
					id={LAYER["link-lines"]}
					type="line"
					paint={{
						"line-color": ["case", MARKED, ink.draft, ink.link],
						"line-opacity": [
							"case",
							SELECTED,
							0,
							["*", ["case", MARKED, MARKED_LINE_OPACITY, 0.65], FADE],
						],
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
						"line-dasharray": dashes(LINK_DASH_PX),
					}}
				/>
				<Layer
					id={LAYER["link-hits"]}
					type="line"
					paint={{
						"line-opacity": 0,
						"line-width": HIT_PX,
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
				{results && (
					<Layer
						id={LAYER["result-link-casings"]}
						type="line"
						filter={COLOURED}
						paint={{
							"line-color": ink.foreground,
							"line-opacity": ["*", 0.3, FADE],
							"line-width": ["+", RESULT_WIDTH, 2],
							"line-offset": ["get", "offsetInPixels"],
							"line-dasharray": dashes(LINK_DASH_PX, ["+", RESULT_WIDTH, 2]),
						}}
					/>
				)}
				{results && (
					<Layer
						id={LAYER["result-links"]}
						type="line"
						filter={COLOURED}
						paint={{
							"line-color": ["get", "colour"],
							"line-opacity": FADE,
							"line-width": RESULT_WIDTH,
							"line-offset": ["get", "offsetInPixels"],
							"line-dasharray": dashes(LINK_DASH_PX, RESULT_WIDTH),
						}}
					/>
				)}
			</Source>
			<Source id="branch-symbols" type="geojson" data={drawn.symbols}>
				<Layer
					id={LAYER["transformer-symbols"]}
					type="symbol"
					filter={[
						"all",
						["==", ["get", "glyph"], "transformer"],
						NOT_SELECTED,
					]}
					layout={transformerLayout}
					paint={{ "icon-opacity": FADE }}
				/>
				<Layer
					id={LAYER["link-arrows"]}
					type="symbol"
					filter={["all", ["==", ["get", "glyph"], "arrow"], NOT_SELECTED]}
					layout={arrowLayout}
					paint={{ "icon-opacity": ["*", 0.65, FADE] }}
				/>
			</Source>
			{drawn.arrows && (
				<Source id="flow-arrows" type="geojson" data={drawn.arrows}>
					<Layer
						id={LAYER["flow-arrows"]}
						type="symbol"
						layout={{ ...arrowLayout, "icon-image": fill("arrow", ink.halo) }}
						paint={{ "icon-opacity": FADE }}
					/>
				</Source>
			)}
			<Source id="buses" type="geojson" data={drawn.buses}>
				<Layer
					id={LAYER["bus-dots"]}
					type="circle"
					filter={["all", ["get", "shown"], ["!", ["get", "full"]], NOT_KEPT]}
					paint={dotPaint}
				/>
				<Layer
					id={LAYER["bus-dot-labels"]}
					type="symbol"
					filter={[
						"all",
						["!", ["get", "full"]],
						[">", ["get", "buses"], 1],
						NOT_KEPT,
					]}
					layout={dotLabelLayout}
					paint={labelPaint}
				/>
				<Layer
					id={LAYER.buses}
					type="symbol"
					filter={["all", ["get", "full"], NOT_KEPT]}
					layout={busLayout}
					paint={busPaint}
				/>
			</Source>
			<Source id="markers" type="geojson" data={drawn.markers}>
				<Layer
					id={LAYER.markers}
					type="symbol"
					filter={["!", ON_TOP]}
					layout={markerLayout}
					paint={{ "icon-opacity": FADE }}
				/>
				<Layer
					id={LAYER["marker-marks"]}
					type="symbol"
					filter={["all", MARKED, NOT_SELECTED, NOT_KEPT]}
					layout={markRing}
					paint={{ "icon-opacity": FADE }}
				/>
			</Source>
			<Source id="bubbles" type="geojson" data={drawn.bubbles}>
				<Layer
					id={LAYER.bubbles}
					type="circle"
					paint={{
						"circle-radius": ["/", ["get", "size"], 2],
						"circle-opacity": FADE,
						"circle-stroke-opacity": FADE,
						"circle-color": colourOr(ink.halo),
						"circle-stroke-color": [
							"case",
							hoveredBubble,
							ink.selected,
							ink.border,
						],
						"circle-stroke-width": ["case", hoveredBubble, 2, 1],
					}}
				/>
				<Layer
					id={LAYER["bubble-counts"]}
					type="symbol"
					layout={{
						"text-field": ["get", "label"],
						"text-font": FONT,
						"text-size": BUBBLE_TEXT_PX,
						"text-allow-overlap": true,
						"text-ignore-placement": true,
					}}
					paint={{ "text-color": ink.foreground, "text-opacity": FADE }}
				/>
			</Source>
			<Layer
				source="branches"
				id={LAYER["branch-selection"]}
				type="line"
				filter={SELECTED}
				paint={{
					"line-color": ["case", MARKED, ink.draft, ink.selected],
					"line-opacity": [
						"*",
						["case", MARKED, MARKED_CASING_OPACITY, 0.2],
						HIGHLIGHT_FADE,
					],
					"line-width": ["+", ["get", "width"], 2 * RING_PX],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				id={LAYER["branch-selected"]}
				source="branches"
				type="line"
				filter={["any", SELECTED, hoveredBranch]}
				layout={{ "line-cap": "round", "line-join": "round" }}
				paint={{
					"line-color": ink.selected,
					"line-opacity": ["*", lit, HIGHLIGHT_FADE],
					"line-width": ["get", "width"],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				source="links"
				id={LAYER["link-selection"]}
				type="line"
				filter={SELECTED}
				paint={{
					"line-color": ["case", MARKED, ink.draft, ink.selected],
					"line-opacity": [
						"*",
						["case", MARKED, MARKED_CASING_OPACITY, 0.2],
						HIGHLIGHT_FADE,
					],
					"line-width": ["+", ["get", "width"], 2 * RING_PX],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				id={LAYER["link-selected"]}
				source="links"
				type="line"
				filter={["any", SELECTED, hoveredLink]}
				paint={{
					"line-color": ink.selected,
					"line-opacity": ["*", lit, HIGHLIGHT_FADE],
					"line-width": ["get", "width"],
					"line-offset": ["get", "offsetInPixels"],
					"line-dasharray": dashes(LINK_DASH_PX),
				}}
			/>
			<Layer
				id={LAYER["transformer-symbols-selected"]}
				source="branch-symbols"
				type="symbol"
				filter={["all", ["==", ["get", "glyph"], "transformer"], SELECTED]}
				layout={transformerLayout}
				paint={{ "icon-opacity": HIGHLIGHT_FADE }}
			/>
			<Layer
				id={LAYER["link-arrows-selected"]}
				source="branch-symbols"
				type="symbol"
				filter={["all", ["==", ["get", "glyph"], "arrow"], SELECTED]}
				layout={arrowLayout}
				paint={{ "icon-opacity": HIGHLIGHT_FADE }}
			/>
			<Layer
				id={LAYER["bus-dots-kept"]}
				source="buses"
				type="circle"
				filter={["all", ["get", "shown"], ["!", ["get", "full"]], KEPT]}
				paint={dotPaint}
			/>
			<Layer
				id={LAYER["bus-dot-labels-kept"]}
				source="buses"
				type="symbol"
				filter={[
					"all",
					["!", ["get", "full"]],
					[">", ["get", "buses"], 1],
					KEPT,
				]}
				layout={dotLabelLayout}
				paint={labelPaint}
			/>
			<Layer
				id={LAYER["bus-kept"]}
				source="buses"
				type="symbol"
				filter={["all", ["get", "full"], KEPT]}
				layout={busLayout}
				paint={busPaint}
			/>
			<Layer
				source="buses"
				id={LAYER["bus-hover"]}
				type="circle"
				filter={["all", ["get", "shown"], NOT_SELECTED, hoveredBus]}
				paint={{
					"circle-radius": busRingRadius,
					"circle-opacity": 0,
					"circle-stroke-color": ink.halo,
					"circle-stroke-opacity": FADE,
					"circle-stroke-width": 4,
				}}
			/>
			<Layer
				source="buses"
				id={LAYER["bus-selection"]}
				type="circle"
				filter={["all", ["get", "shown"], ["any", SELECTED, hoveredBus]]}
				paint={{
					"circle-radius": busRingRadius,
					"circle-opacity": 0,
					"circle-stroke-color": [
						"case",
						SELECTED,
						ink.selected,
						ink.foreground,
					],
					"circle-stroke-opacity": HIGHLIGHT_FADE,
					"circle-stroke-width": 2,
				}}
			/>
			<Layer
				id={LAYER["markers-kept"]}
				source="markers"
				type="symbol"
				filter={ON_TOP}
				layout={markerLayout}
				paint={{ "icon-opacity": FADE }}
			/>
			<Layer
				id={LAYER["marker-marks-kept"]}
				source="markers"
				type="symbol"
				filter={["all", MARKED, NOT_SELECTED, KEPT]}
				layout={markRing}
				paint={{ "icon-opacity": FADE }}
			/>
			<Layer
				id={LAYER["marker-ring"]}
				source="markers"
				type="symbol"
				filter={SELECTED}
				layout={ringLayout([
					"case",
					MARKED,
					`ring|${ink.selected}|outline|${ink.draft}`,
					`ring|${ink.selected}|outline|${ink.halo}`,
				])}
				paint={{ "icon-opacity": HIGHLIGHT_FADE }}
			/>
		</>
	);
});
