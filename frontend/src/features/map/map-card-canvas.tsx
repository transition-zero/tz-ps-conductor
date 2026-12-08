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
import { FIT_MAX_ZOOM, type MapKind } from "@/features/map/constants";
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
	cooperative,
}: {
	network: Network;
	results: MapResults | undefined;
	view: RefObject<LngLatBoundsLike | null>;
	locate: RefObject<((key: string) => void) | null>;
	tooltip: (hover: MapCardHover) => ReactNode;
	onMerging: (merging: boolean) => void;
	onNoWebGL: () => void;
	/** On a dashboard, where the page must scroll past the map. */
	cooperative: boolean;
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
			const points = (
				kind === "link"
					? drawn.links.features
					: drawn.branches.features.filter(
							({ properties }) => properties.type === "line",
						)
			)
				.filter(({ properties }) => properties.name === name)
				.flatMap(({ geometry }) =>
					geometry.type === "LineString"
						? geometry.coordinates
						: geometry.coordinates.flat(),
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
					maxZoom: FIT_MAX_ZOOM,
				},
			);
		};
		return () => {
			locate.current = null;
		};
	}, [drawn, locate]);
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
				cursor={shown ? "pointer" : undefined}
				mapEvents={events}
				onZoom={setZoom}
				onIdle={() => {
					const bounds = map.current?.getBounds();
					if (bounds) view.current = bounds.toArray() as LngLatBoundsLike;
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
				cooperative={cooperative}
			/>
			<MapControlsZoom
				inspecting={false}
				container={pane}
				onZoomIn={() => map.current?.zoomIn()}
				onZoomOut={() => map.current?.zoomOut()}
				onFit={() => {
					view.current = null;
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
