import { Layer, Source } from "@vis.gl/react-maplibre";
import type { ExpressionSpecification } from "maplibre-gl";
import { memo } from "react";
import {
	ARROW_PX,
	BADGE_TEXT_PX,
	BUBBLE_TEXT_PX,
	BUS_PX,
	DOT_PX_BY_ZOOM,
	DOT_RING_PX,
	GLYPH_PX,
	HIT_PX,
	LINK_DASH_PX,
	MAP_FONT_BOLD,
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
};

const FONT = [MAP_FONT_BOLD, "Noto Sans Bold"];
const DOT_LABEL_TEXT_PX = 11;

const byZoom = (size: (px: number) => number): ExpressionSpecification =>
	[
		"interpolate",
		["linear"],
		["zoom"],
		...DOT_PX_BY_ZOOM.flatMap(([zoom, px]) => [zoom, size(px)]),
	] as ExpressionSpecification;

export const MapLayers = memo(function MapLayers({
	drawn,
	ink,
}: {
	drawn: ReturnType<typeof drawZoom>;
	ink: MapInk;
}) {
	const fill = (glyph: string, color: string) => `${glyph}|${color}|fill`;
	return (
		<>
			<Source id="merged" type="geojson" data={drawn.merged}>
				<Layer
					id="merged-lines"
					type="line"
					layout={{ "line-cap": "round" }}
					paint={{
						"line-color": ink.muted,
						"line-opacity": 0.4,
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
						"line-opacity": 0.32,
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
			<Source id="links" type="geojson" data={drawn.links}>
				<Layer
					id="link-lines"
					type="line"
					paint={{
						"line-color": ink.link,
						"line-opacity": 0.65,
						"line-width": ["get", "width"],
						"line-offset": ["get", "offsetInPixels"],
						"line-dasharray": [
							"semiliteral",
							[
								["/", LINK_DASH_PX.on, ["get", "width"]],
								["/", LINK_DASH_PX.off, ["get", "width"]],
							],
						],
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
					paint={{ "icon-opacity": 0.65 }}
				/>
			</Source>
			<Source id="buses" type="geojson" data={drawn.buses}>
				<Layer
					id="bus-dots"
					type="circle"
					filter={["all", ["get", "shown"], ["!", ["get", "full"]]]}
					paint={{
						"circle-radius": byZoom((px) => px / 2),
						"circle-color": ink.muted,
						"circle-stroke-color": ink.halo,
						"circle-stroke-width": DOT_RING_PX,
					}}
				/>
				<Layer
					id="bus-dot-labels"
					type="symbol"
					filter={["all", ["!", ["get", "full"]], [">", ["get", "buses"], 1]]}
					layout={{
						"text-field": ["get", "label"],
						"text-font": FONT,
						"text-size": DOT_LABEL_TEXT_PX,
						"text-variable-anchor": ["top", "bottom", "left", "right"],
						"text-radial-offset": byZoom(
							(px) => (px / 2 + DOT_RING_PX) / DOT_LABEL_TEXT_PX,
						),
						"text-allow-overlap": true,
					}}
					paint={{
						"text-color": ink.foreground,
						"text-halo-color": ink.halo,
						"text-halo-width": 1.5,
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
						"icon-opacity": ["case", ["get", "shown"], 1, 0],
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
					layout={{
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
					}}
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
						"icon-image": `badge|${ink.foreground}`,
						"icon-text-fit": "both",
						"icon-text-fit-padding": [0, 2.5, 0, 2.5],
						"icon-allow-overlap": true,
						"icon-ignore-placement": true,
					}}
					paint={{ "text-color": ink.halo }}
				/>
			</Source>
			<Source id="bubbles" type="geojson" data={drawn.bubbles}>
				<Layer
					id="bubbles"
					type="circle"
					paint={{
						"circle-radius": ["/", ["get", "size"], 2],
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
					paint={{ "text-color": ink.foreground }}
				/>
			</Source>
		</>
	);
});
