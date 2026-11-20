import { Layer, Source } from "@vis.gl/react-maplibre";
import type {
	ExpressionSpecification,
	SymbolLayerSpecification,
} from "maplibre-gl";
import {
	ARROW_PX,
	BADGE_TEXT_PX,
	BUBBLE_TEXT_PX,
	BUS_PX,
	DOT_PX,
	GLYPH_PX,
	HIT_PX,
	RING_PX,
	TRANSFORMER_PX,
} from "@/features/map/constants";
import type { drawZoom } from "@/features/map/utils";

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
};

const SELECTED: ExpressionSpecification = ["get", "selected"];
const FADE: ExpressionSpecification = ["get", "fade"];
const UNLESS_KEPT: ExpressionSpecification = ["case", ["get", "kept"], 0, FADE];

const FONT = ["Noto Sans Bold"];

export function MapLayers({
	drawn,
	ink,
}: {
	drawn: ReturnType<typeof drawZoom>;
	ink: MapInk;
}) {
	const fill = (glyph: string, color: string) =>
		`${glyph}|${color}|fill|${ink.halo}`;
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
			"|",
			["case", SELECTED, ink.selected, ink.halo],
		],
		"icon-size": ["/", ["get", "size"], GLYPH_PX],
		"icon-offset": [
			"semiliteral",
			[
				["number", ["get", "offsetXInIconUnits"]],
				["number", ["get", "offsetYInIconUnits"]],
			],
		],
		"icon-allow-overlap": true,
		"icon-ignore-placement": true,
	};
	return (
		<>
			<Source id="merged" type="geojson" data={drawn.merged}>
				<Layer
					id="merged-lines"
					type="line"
					layout={{ "line-cap": "round" }}
					paint={{
						"line-color": ink.muted,
						"line-opacity": ["*", 0.4, FADE],
						"line-width": ["get", "width"],
					}}
				/>
				<Layer
					id="merged-hits"
					type="line"
					paint={{ "line-opacity": 0, "line-width": HIT_PX }}
				/>
			</Source>
			<Source id="branches" type="geojson" data={drawn.branches}>
				<Layer
					id="branch-lines"
					type="line"
					layout={{ "line-cap": "round", "line-join": "round" }}
					paint={{
						"line-color": ink.foreground,
						"line-opacity": ["case", SELECTED, 0, ["*", 0.32, FADE]],
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
				<Layer
					id="branch-hits"
					type="line"
					paint={{
						"line-opacity": 0,
						"line-width": HIT_PX,
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
			</Source>
			<Source id="links" type="geojson" data={drawn.links} promoteId="name">
				<Layer
					id="link-lines"
					type="line"
					paint={{
						"line-color": ink.link,
						"line-opacity": ["case", SELECTED, 0, ["*", 0.65, FADE]],
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
						"line-dasharray": [3, 2.5],
					}}
				/>
				<Layer
					id="link-hits"
					type="line"
					paint={{
						"line-opacity": 0,
						"line-width": HIT_PX,
						"line-offset": ["get", "offsetInPixels"],
					}}
				/>
			</Source>
			<Source id="branch-symbols" type="geojson" data={drawn.symbols}>
				<Layer
					id="transformer-symbols"
					type="symbol"
					filter={["==", ["get", "glyph"], "transformer"]}
					layout={{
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
					}}
					paint={{ "icon-opacity": FADE }}
				/>
				<Layer
					id="link-arrows"
					type="symbol"
					filter={["==", ["get", "glyph"], "arrow"]}
					layout={{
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
					}}
					paint={{ "icon-opacity": ["*", 0.65, FADE] }}
				/>
			</Source>
			<Source id="buses" type="geojson" data={drawn.buses}>
				<Layer
					id="bus-dots"
					type="circle"
					filter={["all", ["get", "shown"], ["!", ["get", "full"]]]}
					paint={{
						"circle-radius": DOT_PX / 2,
						"circle-opacity": UNLESS_KEPT,
						"circle-stroke-opacity": UNLESS_KEPT,
						"circle-color": ink.muted,
						"circle-stroke-color": ink.halo,
						"circle-stroke-width": DOT_PX * 0.175,
					}}
				/>
				<Layer
					id="bus-dot-labels"
					type="symbol"
					filter={["all", ["!", ["get", "full"]], [">", ["get", "buses"], 1]]}
					layout={{
						"text-field": ["get", "label"],
						"text-font": FONT,
						"text-size": 11,
						"text-variable-anchor": ["top", "bottom", "left", "right"],
						"text-radial-offset": 0.6,
					}}
					paint={{
						"text-color": ink.foreground,
						"text-halo-color": ink.halo,
						"text-halo-width": 1.5,
						"text-opacity": FADE,
					}}
				/>
				<Layer
					id="buses"
					type="symbol"
					filter={["get", "full"]}
					layout={{
						"icon-image": fill("node", ink.bus),
						"icon-size": BUS_PX / GLYPH_PX,
						"icon-allow-overlap": true,
						"icon-ignore-placement": true,
						"text-field": ["get", "label"],
						"text-font": FONT,
						"text-size": 11,
						"text-anchor": "top",
						"text-offset": [0, 0.9],
						"text-optional": true,
					}}
					paint={{
						"icon-opacity": ["case", ["get", "shown"], UNLESS_KEPT, 0],
						"text-opacity": FADE,
						"text-color": ink.foreground,
						"text-halo-color": ink.halo,
						"text-halo-width": 1.5,
					}}
				/>
			</Source>
			<Source id="markers" type="geojson" data={drawn.markers}>
				<Layer
					id="markers"
					type="symbol"
					layout={markerLayout}
					paint={{ "icon-opacity": ["case", SELECTED, 0, FADE] }}
				/>
				<Layer
					id="marker-counts"
					type="symbol"
					filter={[">", ["get", "count"], 1]}
					layout={{
						"text-field": ["get", "label"],
						"text-font": FONT,
						"text-size": BADGE_TEXT_PX,
						"text-offset": [
							"semiliteral",
							[
								["number", ["get", "badgeXInEms"]],
								["number", ["get", "badgeYInEms"]],
							],
						],
						"text-allow-overlap": true,
						"text-ignore-placement": true,
					}}
					paint={{
						"text-color": ink.halo,
						"text-halo-color": ink.foreground,
						"text-halo-width": 2.2,
						"text-opacity": FADE,
					}}
				/>
			</Source>
			<Source id="bubbles" type="geojson" data={drawn.bubbles}>
				<Layer
					id="bubbles"
					type="circle"
					paint={{
						"circle-radius": ["/", ["get", "size"], 2],
						"circle-opacity": FADE,
						"circle-stroke-opacity": FADE,
						"circle-color": ink.halo,
						"circle-stroke-color": ink.border,
						"circle-stroke-width": 1,
					}}
				/>
				<Layer
					id="bubble-counts"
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
				id="branch-selection"
				type="line"
				filter={SELECTED}
				paint={{
					"line-color": ink.selected,
					"line-opacity": ["*", 0.2, FADE],
					"line-width": ["+", ["get", "width"], 2 * RING_PX],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				id="branch-selected"
				source="branches"
				type="line"
				filter={SELECTED}
				layout={{ "line-cap": "round", "line-join": "round" }}
				paint={{
					"line-color": ink.selected,
					"line-opacity": FADE,
					"line-width": ["get", "width"],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				source="links"
				id="link-selection"
				type="line"
				filter={SELECTED}
				paint={{
					"line-color": ink.selected,
					"line-opacity": ["*", 0.2, FADE],
					"line-width": ["+", ["get", "width"], 2 * RING_PX],
					"line-offset": ["get", "offsetInPixels"],
				}}
			/>
			<Layer
				id="link-selected"
				source="links"
				type="line"
				filter={SELECTED}
				paint={{
					"line-color": ink.selected,
					"line-opacity": FADE,
					"line-width": ["get", "width"],
					"line-offset": ["get", "offsetInPixels"],
					"line-dasharray": [3, 2.5],
				}}
			/>
			<Layer
				id="bus-kept"
				source="buses"
				type="symbol"
				filter={["all", ["get", "shown"], ["get", "kept"], ["get", "full"]]}
				layout={{
					"icon-image": fill("node", ink.bus),
					"icon-size": BUS_PX / GLYPH_PX,
					"icon-allow-overlap": true,
					"icon-ignore-placement": true,
				}}
				paint={{ "icon-opacity": FADE }}
			/>
			<Layer
				source="buses"
				id="bus-selection"
				type="circle"
				filter={["all", ["get", "shown"], SELECTED]}
				paint={{
					"circle-radius": [
						"case",
						["get", "full"],
						BUS_PX / 2 + RING_PX,
						DOT_PX / 2 + RING_PX,
					],
					"circle-opacity": 0,
					"circle-stroke-opacity": FADE,
					"circle-stroke-color": ink.selected,
					"circle-stroke-width": 2,
				}}
			/>
			<Layer
				id="markers-selected"
				source="markers"
				type="symbol"
				filter={SELECTED}
				layout={markerLayout}
				paint={{ "icon-opacity": FADE }}
			/>
			<Layer
				id="marker-ring"
				source="markers"
				type="symbol"
				filter={SELECTED}
				layout={{
					"icon-image": `ring|${ink.selected}|outline|${ink.halo}`,
					"icon-size": ["/", ["+", ["get", "size"], RING_PX * 2], GLYPH_PX],
					"icon-offset": [
						"semiliteral",
						[
							["number", ["get", "ringXInIconUnits"]],
							["number", ["get", "ringYInIconUnits"]],
						],
					],
					"icon-allow-overlap": true,
					"icon-ignore-placement": true,
				}}
				paint={{ "icon-opacity": FADE }}
			/>
		</>
	);
}
