import type {
	LngLatBoundsLike,
	MapLayerMouseEvent,
	MapRef,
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
			onMouseMove: ({ features, point }: MapLayerMouseEvent) => {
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
			onClick: () => {},
		}),
		[drawn],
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
			/>
			<MapControlsZoom
				inspecting={false}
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
