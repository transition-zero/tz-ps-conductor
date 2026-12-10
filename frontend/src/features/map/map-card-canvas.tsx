import {
	type LngLatBoundsLike,
	type MapLayerMouseEvent,
	type MapRef,
	Marker,
} from "@vis.gl/react-maplibre";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	CLUSTER_MAX_ZOOM,
	FIT_MAX_ZOOM,
	type MapKind,
} from "@/features/map/constants";
import { holds } from "@/features/map/draw-zoom";
import { MapCanvas } from "@/features/map/map-canvas";
import { MapControlsZoom } from "@/features/map/map-controls";
import type { Network } from "@/features/map/network";
import type { MapResults } from "@/features/map/results";
import { useMapDrawing } from "@/features/map/use-map-drawing";
import { fitPadding } from "@/features/map/utils";

const NO_KINDS_HIDDEN = new Set<MapKind>();
// Passed before any layer's reads land, so the card is drawn as a card from the start.
const NO_RESULTS: MapResults = {
	branches: null,
	buses: null,
	branchColour: () => "",
	busColour: () => "",
	dots: false,
	moving: false,
};
const BUS_LAYERS = new Set(["buses", "bus-dots", "bubbles"]);
// Buses drawn this close on screen read as one dot, so a click gathers them all.
const NEAR_PX = 12;
// A cluster of up to this many buses is gathered like buses at one place.
const GATHER_MOST = 12;
// An event inside a marker's panel is the panel's, not the map's. A click on a
// panel's button can redraw the panel before the map sees the click, which detaches its
// target, so read the path the event took when it was sent.
const onPanel = (event: MapLayerMouseEvent) => {
	const sent = event.originalEvent as Event | undefined;
	return (sent?.composedPath?.() ?? []).some(
		(node) =>
			node instanceof Element && node.classList.contains("maplibregl-marker"),
	);
};

/** A click on the map: the buses under it, where, or none for empty map. */
export type MapCardBusClick = {
	names: readonly string[];
	at: [number, number];
	/** A cluster gathers buses at different places; a spot holds buses at one place. */
	kind: "spot" | "cluster";
} | null;

const HOVERED = new Set([
	"branch-hits",
	"link-hits",
	"merged-hits",
	"buses",
	"bus-dots",
	"bubbles",
]);

export type MapCardHover = {
	layer: string;
	properties: Record<string, unknown>;
	/** A merged line's lines and links, or a bubble's buses. */
	members: readonly { key: string; forward: boolean }[];
	names: readonly string[];
	/** The map's size, so the tooltip opens away from the nearer edges. */
	width: number;
	height: number;
	x: number;
	y: number;
};

/**
 * A map card's map. `view` holds where it was last moved to, so a map released off
 * screen opens there again; `locate` is set to zoom to a branch by its results key.
 */
export function MapCardCanvas({
	network,
	results,
	view,
	locate,
	tooltip,
	onMerging,
	onNoWebGL,
	onView,
	onBusClick,
	marker,
	inspecting = false,
}: {
	network: Network;
	results: MapResults | undefined;
	view: RefObject<LngLatBoundsLike | null>;
	locate: RefObject<((key: string) => void) | null>;
	tooltip: (hover: MapCardHover) => ReactNode;
	onMerging: (merging: boolean) => void;
	onNoWebGL: () => void;
	/** Called with [[west, south], [east, north]] each time the map settles. */
	onView?: (bounds: [[number, number], [number, number]]) => void;
	onBusClick?: (click: MapCardBusClick) => void;
	/** Whether a panel fills the map's top right, which the zoom controls then make room for. */
	inspecting?: boolean;
	/** A panel pinned to a place on the map, which moves with it. */
	marker?: {
		at: [number, number];
		content: ReactNode;
		/** Centred on its place, or above it, pointing down; above when left out. */
		centred?: boolean;
	} | null;
}) {
	const map = useRef<MapRef | null>(null);
	const pane = useRef<HTMLDivElement | null>(null);
	const loaded = useRef(false);
	const [zoom, setZoom] = useState(0);
	const [basemapFailed, setBasemapFailed] = useState(false);
	const [hover, setHover] = useState<MapCardHover | null>(null);
	const { drawn } = useMapDrawing({
		network,
		zoom,
		hidden: NO_KINDS_HIDDEN,
		selection: null,
		filterFade: null,
		tabType: null,
	});
	useEffect(() => {
		locate.current = (key) => {
			const [kind, name] = [key.slice(0, 4), key.slice(5)];
			const points = network.branches
				.filter((branch) => branch.type === kind && branch.name === name)
				.flatMap(({ legs }) =>
					legs.flatMap(({ from, to }) => [from.at, to.at]),
				);
			if (points.length === 0) return;
			const lons = points.map(([lon]) => lon ?? 0);
			const lats = points.map(([, lat]) => lat ?? 0);
			map.current?.fitBounds(
				[
					[Math.min(...lons), Math.min(...lats)],
					[Math.max(...lons), Math.max(...lats)],
				],
				{
					padding: fitPadding(
						pane.current?.clientWidth ?? 0,
						pane.current?.clientHeight ?? 0,
					),
					// Past the clustering, so the branch is drawn however short.
					maxZoom: CLUSTER_MAX_ZOOM + 1,
				},
			);
		};
		return () => {
			locate.current = null;
		};
	}, [network, locate]);
	const merging = drawn.merged.features.length > 0;
	useEffect(() => onMerging(merging), [merging, onMerging]);
	const [opened] = useState(() => view.current);
	// A map opened again where it was moved to keeps its zoom, however close.
	const fit = () =>
		opened
			? { padding: 0 }
			: {
					padding: fitPadding(
						pane.current?.clientWidth ?? 0,
						pane.current?.clientHeight ?? 0,
					),
					maxZoom: FIT_MAX_ZOOM,
				};
	const events = useMemo(
		() => ({
			onMouseMove: (event: MapLayerMouseEvent) => {
				if (onPanel(event)) return setHover(null);
				const { features, point } = event;
				const hit = features?.find(({ layer }) => HOVERED.has(layer.id));
				setHover(
					hit
						? {
								layer: hit.layer.id,
								properties: hit.properties,
								members:
									drawn.mergedMembers.get(String(hit.properties.id)) ?? [],
								names:
									drawn.gatheredNames.get(Number(hit.properties.id)) ??
									drawn.spotNames(String(hit.properties.name)),
								x: point.x,
								y: point.y,
								width: pane.current?.clientWidth ?? 0,
								height: pane.current?.clientHeight ?? 0,
							}
						: null,
				);
			},
			onMouseOut: () => setHover(null),
			onMouseDown: () => {},
			onMouseUp: () => {},
			onMoveStart: () => setHover(null),
			onClick: (event: MapLayerMouseEvent) => {
				if (!onBusClick || onPanel(event)) return;
				const hit = event.features?.find(({ layer }) =>
					BUS_LAYERS.has(layer.id),
				);
				if (!hit) return onBusClick(null);
				const gathered = drawn.gatheredNames.get(Number(hit.properties.id));
				const spot = network.spotById.get(String(hit.properties.name));
				const [lng, lat] = spot?.at ?? [event.lngLat.lng, event.lngLat.lat];
				const at: [number, number] = [lng ?? 0, lat ?? 0];
				if (gathered && gathered.length > GATHER_MOST)
					return onBusClick({ names: gathered, at, kind: "cluster" });
				// Every bus drawn within a few pixels of the click: the dot clicked, and those
				// at nearly the same place that it hides.
				const near = new Set<string>(
					gathered ?? drawn.spotNames(String(hit.properties.name)),
				);
				const instance = map.current;
				if (instance)
					for (const each of network.spots) {
						const { x, y } = instance.project(each.at as [number, number]);
						if (Math.hypot(x - event.point.x, y - event.point.y) <= NEAR_PX)
							for (const name of each.names) near.add(name);
					}
				onBusClick({ names: [...near].sort(), at, kind: "spot" });
			},
		}),
		[drawn, network, onBusClick],
	);
	const shown =
		hover !== null && holds(drawn, hover.layer, hover.properties)
			? hover
			: null;
	return (
		<div ref={pane} className="absolute inset-0 isolate">
			<MapCanvas
				map={map}
				basemap={{ attempt: 0, failed: basemapFailed }}
				bounds={opened ?? network.bounds ?? undefined}
				fitOptions={fit}
				drawn={drawn}
				live={null}
				mapEvents={events}
				onZoom={setZoom}
				onIdle={() => {
					const bounds = map.current?.getBounds();
					if (!bounds) return;
					const corners = bounds.toArray() as [
						[number, number],
						[number, number],
					];
					view.current = corners;
					onView?.(corners);
				}}
				onLoad={() => {
					loaded.current = true;
				}}
				onError={(event) => {
					if (event.error?.name === "GPUInitializationError") onNoWebGL();
					else if (!loaded.current) setBasemapFailed(true);
				}}
				attribution="bottom-right"
				results={results ?? NO_RESULTS}
			>
				{marker && (
					<Marker
						longitude={marker.at[0]}
						latitude={marker.at[1]}
						anchor={marker.centred ? "center" : "bottom"}
						offset={marker.centred ? [0, 0] : [0, -12]}
					>
						{marker.content}
					</Marker>
				)}
			</MapCanvas>
			<MapControlsZoom
				inspecting={inspecting}
				container={pane}
				onZoomIn={() => map.current?.zoomIn()}
				onZoomOut={() => map.current?.zoomOut()}
				onFit={() => {
					if (network.bounds)
						map.current?.fitBounds(network.bounds, {
							padding: fitPadding(
								pane.current?.clientWidth ?? 0,
								pane.current?.clientHeight ?? 0,
							),
							maxZoom: FIT_MAX_ZOOM,
						});
				}}
			/>
			{shown && tooltip(shown)}
		</div>
	);
}
