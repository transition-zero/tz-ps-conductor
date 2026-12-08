import "maplibre-gl/dist/maplibre-gl.css";
import { useLingui } from "@lingui/react/macro";
import {
	AttributionControl,
	type ControlPosition,
	type ErrorEvent,
	type LngLatBoundsLike,
	type MapLayerMouseEvent,
	Map as MapLibre,
	type MapRef,
} from "@vis.gl/react-maplibre";
import type { FitBoundsOptions, Map as MapLibreMap } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { type RefObject, useCallback, useEffect, useMemo } from "react";
import { drawGlyph, quietBasemap } from "@/features/map/basemap";
import {
	BASEMAP_FALLBACK,
	BASEMAP_INK,
	BASEMAP_STYLE,
	MAP_FONT_BOLD,
	MAX_ZOOM,
} from "@/features/map/constants";
import type { drawZoom } from "@/features/map/draw-zoom";
import { INTERACTIVE } from "@/features/map/map-hits";
import { DOT_STEPS, type MapInk, MapLayers } from "@/features/map/map-layers";
import type { MapHover } from "@/features/map/map-tooltip";
import {
	type MapResults,
	spreadForResults,
	withResults,
} from "@/features/map/results";
import { minZoomForPaneWidth } from "@/features/map/utils";
import { useDarkMode } from "@/hooks/use-dark-mode";

const mapLib = import("maplibre-gl").then((lib) => {
	lib.setWorkerUrl(workerUrl);
	return lib;
});

// MapLibre parses neither a color-mix() nor the color(srgb …) a browser computes it to.
function plainColour(name: string) {
	const probe = document.createElement("span");
	probe.style.color = `var(--${name})`;
	document.body.append(probe);
	const computed = getComputedStyle(probe).color;
	probe.remove();
	const srgb =
		/^color\(srgb ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)(?: \/ ([\d.]+%?))?\)$/.exec(
			computed,
		);
	if (srgb === null) return computed;
	const [r, g, b] = srgb
		.slice(1, 4)
		.map((part) => Math.round(Math.min(1, Math.max(0, Number(part))) * 255));
	return `rgb(${r} ${g} ${b}${srgb[4] === undefined ? "" : ` / ${srgb[4]}`})`;
}

function readInk(): MapInk {
	const css = getComputedStyle(document.documentElement);
	const value = (name: string) => css.getPropertyValue(`--${name}`).trim();
	return {
		foreground: value("foreground"),
		halo: value("card"),
		muted: value("muted-foreground"),
		border: value("border-strong"),
		bus: value("type-node"),
		link: value("type-link"),
		transformer: value("type-transformer"),
		generator: value("type-generator"),
		load: value("type-load"),
		storageUnit: value("type-storage-unit"),
		store: value("type-store"),
		selected: value("ring"),
		draft: plainColour("draft-mark"),
	};
}

const DOT_STEP_MS = 50;

function useMovingDots(map: RefObject<MapRef | null>, moving: boolean) {
	useEffect(() => {
		if (!moving) return;
		let step = 0;
		const timer = setInterval(() => {
			const instance = map.current?.getMap();
			step = (step + 1) % DOT_STEPS.length;
			const back = DOT_STEPS[(DOT_STEPS.length - step) % DOT_STEPS.length];
			for (const [id, dashes] of [
				["flow-dots-forward", DOT_STEPS[step]],
				["flow-dots-backward", back],
			] as const)
				if (instance?.getLayer(id))
					instance.setPaintProperty(id, "line-dasharray", dashes);
		}, DOT_STEP_MS);
		return () => clearInterval(timer);
	}, [map, moving]);
}

// Only an interactive map takes this floor: a pane the user cannot pan would crop the
// part of the network the floor stops the fit from showing.
function capZoomOutToPane(instance: MapLibreMap) {
	instance.setMinZoom(minZoomForPaneWidth(instance.getContainer().clientWidth));
}

export function MapCanvas({
	map,
	basemap,
	bounds,
	fitOptions,
	drawn,
	live,
	cursor,
	mapEvents,
	onZoom,
	onIdle,
	onLoad,
	onError,
	onResize,
	interactive = true,
	attribution = "bottom-left",
	results,
	cooperative = false,
}: {
	map: RefObject<MapRef | null>;
	basemap: { attempt: number; failed: boolean };
	bounds?: LngLatBoundsLike;
	fitOptions: () => FitBoundsOptions;
	drawn: ReturnType<typeof drawZoom>;
	live: (MapHover & { drawn: ReturnType<typeof drawZoom> }) | null;
	cursor?: string;
	mapEvents?: {
		onMouseMove: (event: MapLayerMouseEvent) => void;
		onMouseDown: () => void;
		onMouseUp: (event: MapLayerMouseEvent) => void;
		onMouseOut: () => void;
		onMoveStart: () => void;
		onClick: (event: MapLayerMouseEvent) => void;
	};
	onZoom: (zoom: number) => void;
	onIdle?: () => void;
	onLoad?: () => void;
	onError: (event: ErrorEvent) => void;
	onResize?: () => void;
	interactive?: boolean;
	attribution?: ControlPosition;
	/** A map card's results at the step shown. */
	results?: MapResults;
	/** A plain wheel scrolls the page; ⌘ or Ctrl with the wheel, or a pinch, zooms. */
	cooperative?: boolean;
}) {
	const { t } = useLingui();
	const dark = useDarkMode();
	// biome-ignore lint/correctness/useExhaustiveDependencies: readInk reads the CSS tokens that `dark` switches
	const ink = useMemo(readInk, [dark]);
	const flow = results?.branches?.flows != null;
	const dots = flow && results?.dots === true;
	const held = results !== undefined;
	const spread = useMemo(
		() => (held ? spreadForResults(drawn, flow) : drawn),
		[drawn, held, flow],
	);
	const shown = useMemo(
		() => (results ? withResults(drawn, results, spread) : drawn),
		[drawn, results, spread],
	);
	const layered = useMemo(
		() => (held ? { flow, dots } : undefined),
		[held, flow, dots],
	);
	useMovingDots(map, dots && results?.moving === true);
	const attach = useCallback(
		(ref: MapRef | null) => {
			map.current = ref;
			if (ref === null) return;
			const instance = ref.getMap();
			if (interactive) capZoomOutToPane(instance);
			onZoom(Math.round(instance.getZoom()));
			instance.keyboard.disableRotation();
			instance.touchZoomRotate.disableRotation();
			const controls = instance
				.getContainer()
				.querySelector(".maplibregl-control-container");
			const keepBrowserMenu = (event: Event) => event.stopPropagation();
			controls?.addEventListener("contextmenu", keepBrowserMenu);
			instance.setMissingStyleImageResolver((id) => {
				const drawn = drawGlyph(id);
				if (drawn === null) return;
				const { image, ...options } = drawn;
				instance.addImage(id, image, options);
			});
			return () => {
				map.current = null;
				instance.setMissingStyleImageResolver(null);
				controls?.removeEventListener("contextmenu", keepBrowserMenu);
			};
		},
		[interactive, map, onZoom],
	);
	return (
		<MapLibre
			key={`${basemap.attempt}:${basemap.failed}`}
			ref={attach}
			mapLib={mapLib}
			mapStyle={
				basemap.failed
					? BASEMAP_FALLBACK
					: BASEMAP_STYLE[dark ? "dark" : "light"]
			}
			transformStyle={(_, next) =>
				quietBasemap(
					next,
					BASEMAP_INK[
						document.documentElement.classList.contains("dark")
							? "dark"
							: "light"
					],
				)
			}
			transformRequest={(url, type) =>
				type === "Glyphs"
					? {
							url: url.replace(`${MAP_FONT_BOLD},`, ""),
						}
					: undefined
			}
			locale={{
				"Map.Title": t`Map`,
				"AttributionControl.ToggleAttribution": t`Toggle attribution`,
				"AttributionControl.MapFeedback": t`Map feedback`,
				...(cooperative && {
					"CooperativeGesturesHandler.WindowsHelpText": t`Use Ctrl + scroll to zoom the map`,
					"CooperativeGesturesHandler.MacHelpText": t`Use ⌘ + scroll to zoom the map`,
					"CooperativeGesturesHandler.MobileHelpText": t`Use two fingers to move the map`,
				}),
			}}
			initialViewState={{
				bounds,
				get fitBoundsOptions() {
					return fitOptions();
				},
			}}
			maxZoom={MAX_ZOOM}
			maxPitch={0}
			dragRotate={false}
			touchPitch={false}
			interactive={interactive}
			cooperativeGestures={cooperative}
			attributionControl={false}
			style={{ position: "absolute", inset: 0 }}
			interactiveLayerIds={INTERACTIVE}
			cursor={cursor}
			{...mapEvents}
			onIdle={onIdle}
			onZoom={(event) => onZoom(Math.round(event.viewState.zoom))}
			onLoad={onLoad}
			onError={onError}
			onResize={() => {
				const instance = map.current?.getMap();
				if (interactive && instance !== undefined) capZoomOutToPane(instance);
				onResize?.();
			}}
		>
			<AttributionControl position={attribution} compact />
			<MapLayers drawn={shown} ink={ink} hovered={live} results={layered} />
		</MapLibre>
	);
}
