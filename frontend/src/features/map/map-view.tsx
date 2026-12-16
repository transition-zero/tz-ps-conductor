import { useLingui } from "@lingui/react/macro";
import type { ErrorEvent, MapRef } from "@vis.gl/react-maplibre";
import type { AJAXError } from "maplibre-gl";
import {
	type ComponentProps,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import type { DraftRecord } from "@/features/drafts/record";
import { useInspector } from "@/features/inspector/use-inspector";
import {
	BASEMAP_STYLE,
	FIT_MAX_ZOOM,
	FLY_DURATION_MS,
	type MapKind,
	type MapType,
} from "@/features/map/constants";
import type { MapKeys, Struck } from "@/features/map/draft-map";
import { MapCanvas } from "@/features/map/map-canvas";
import { MapControls, MapControlsZoom } from "@/features/map/map-controls";
import { MapFilterChip } from "@/features/map/map-filter-chip";
import { MapMenu } from "@/features/map/map-menu";
import { MapPane } from "@/features/map/map-pane";
import { MapStatus, MapStatusNoWebGL } from "@/features/map/map-status";
import { MapTable } from "@/features/map/map-table";
import { MapTooltip } from "@/features/map/map-tooltip";
import { hasPlace, type Network } from "@/features/map/network";
import {
	parseSelected,
	revealSelection,
	type Selection,
	tableAt,
} from "@/features/map/selection";
import { useBusFilter } from "@/features/map/use-bus-filter";
import { useMapDrawing } from "@/features/map/use-map-drawing";
import { useMapInspect } from "@/features/map/use-map-inspect";
import { useMapLayout } from "@/features/map/use-map-layout";
import { useMapPointer } from "@/features/map/use-map-pointer";
import { useMapTable } from "@/features/map/use-map-table";
import { fitPadding, holdsKey } from "@/features/map/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { cn } from "@/lib/utils";
import { ContextMenu, ContextMenuTrigger } from "@/ui/context-menu";

const BASEMAP_ORIGIN = new URL(BASEMAP_STYLE.light).origin;

const NO_MEMBERS: ReadonlySet<string> = new Set();

export function MapView({
	network,
	keys,
	struck,
	held,
	project,
	name,
	version,
	pinned,
	selected,
	onSelect,
	onRefreshRetry,
	empty = false,
}: {
	network: Network;
	keys: MapKeys;
	struck?: Struck;
	held?: DraftRecord;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	selected?: string;
	onSelect: (selected: string | undefined) => void;
	// Set while a failed read of a newer map leaves this one drawn.
	onRefreshRetry?: () => void;
	// A network with no buses opens with its table, where they are added.
	empty?: boolean;
}) {
	const { t } = useLingui();
	const [basemap, setBasemap] = useState({
		attempt: 0,
		loaded: false,
		failed: false,
		tilesFailed: false,
	});
	const [full, setFull] = useState(false);
	const [noWebGL, setNoWebGL] = useState(false);
	const section = useRef<HTMLElement | null>(null);
	const trigger = useRef<HTMLButtonElement | null>(null);
	const enterFull = () => {
		setFull(true);
		section.current?.focus();
		track("full_view_toggled", { open: "yes", where: "map", via: "button" });
	};
	const exitFull = (via: UsageEvents["full_view_toggled"]["via"]) => {
		setFull(false);
		trigger.current?.focus();
		track("full_view_toggled", { open: "no", where: "map", via });
	};
	const toggleTable = (open: boolean) =>
		track("panel_toggled", { panel: "map_table", open: open ? "yes" : "no" });
	const map = useRef<MapRef | null>(null);
	// Set by the Split toggle; the pane has its new height only at the map's next resize.
	const refit = useRef(false);
	const [kindsOff, setKindsOff] = useState<ReadonlySet<MapKind>>(new Set());
	const selection = useMemo(() => parseSelected(selected), [selected]);
	const drawnSelection = useMemo(() => {
		if (selection === null) return null;
		const drawn = keys.drawnOf(selection.type, selection.name);
		return drawn === undefined ? null : { ...selection, name: drawn };
	}, [selection, keys]);
	const keyOf = (drawn: Selection): Selection => ({
		...drawn,
		name: keys.keyOf(drawn.type, drawn.name),
	});
	const split = useMapLayout((state) => state.split);
	// Only as the view opens, so Close still closes the table.
	const opensSplit = useRef(empty);
	useEffect(() => {
		if (opensSplit.current) useMapLayout.setState({ split: true });
	}, []);
	// A refresh that leaves nothing on the map closes what was inspected on it, unless
	// the inspector holds input, which waits to be discarded.
	useEffect(() => {
		const inspector = useInspector.getState();
		if (empty && !inspector.unsaved) inspector.close();
	}, [empty]);
	const type = useMapTable((state) => state.type);
	const { bus, counts, members, flies, filterFade, setFilter } = useBusFilter(
		network,
		keys,
		struck,
		selected,
		selection,
	);
	const { pane, attachPane, inspect, inspecting, inspected, followVersion } =
		useMapInspect({
			project,
			name,
			version,
			pinned,
			held,
			selected,
			section,
			onSelect,
		});
	const fitOptions = () => ({
		padding: fitPadding(
			pane.current?.clientWidth ?? 0,
			pane.current?.clientHeight ?? 0,
		),
		maxZoom: FIT_MAX_ZOOM,
	});
	const pick = (next: Selection) =>
		useInspector.getState().guard(() => {
			const encoded = `${next.type}/${next.name}`;
			if (
				bus !== null &&
				!holdsKey(members?.get(next.type) ?? NO_MEMBERS, next.name)
			)
				setFilter(null);
			revealSelection(encoded, tableAt({ project, name, version: pinned }));
			if (encoded !== selected) onSelect(encoded);
		});
	const [menuOpen, setMenuOpen] = useState(false);
	const chip = bus !== null && (
		<MapFilterChip
			bus={bus}
			onClear={() => {
				setFilter(null);
				section.current?.focus();
			}}
		/>
	);
	const showType = (next: MapType) => {
		useMapTable.setState(({ type }) => ({
			type: next,
			reveal: null,
			...(next !== type && { filters: null }),
		}));
		useMapLayout.setState({ split: true });
	};
	// A fly the prompt holds runs on the map drawn when it is confirmed.
	const latest = useRef({ network, keys, struck });
	useEffect(() => {
		latest.current = { network, keys, struck };
	}, [network, keys, struck]);
	const fly = (next: Selection, id: string | undefined) =>
		useInspector.getState().guard(() => {
			const {
				network: drawnNow,
				keys: keysNow,
				struck: struckNow,
			} = latest.current;
			const drawnName = keysNow.drawnOf(next.type, next.name);
			const port = drawnNow.ports[next.type].find(
				({ name }) => name === drawnName,
			);
			if (
				port === undefined ||
				keysNow.createId(next.type, port.name) !== id ||
				struckNow?.get(next.type)?.has(port.name) ||
				!hasPlace(drawnNow, next.type, port)
			)
				return;
			useInspector.getState().close();
			onSelect(`${next.type}/${next.name}`);
			const buses = new Set(port.buses);
			const points = drawnNow.spots
				.filter((spot) => spot.names.some((bus) => buses.has(bus)))
				.map((spot) => spot.at);
			const ref = map.current;
			if (ref === null || points.length === 0) return;
			const xs = points.map(([x]) => x);
			const ys = points.map(([, y]) => y);
			ref.fitBounds(
				[
					[Math.min(...xs), Math.min(...ys)],
					[Math.max(...xs), Math.max(...ys)],
				],
				{
					...fitOptions(),
					maxZoom: Math.max(FIT_MAX_ZOOM, ref.getZoom()),
					duration: FLY_DURATION_MS,
				},
			);
		});
	const mapTable = (open: boolean) => (
		<MapTable
			count={counts}
			members={members?.get(type) ?? NO_MEMBERS}
			flies={flies.get(type) ?? NO_MEMBERS}
			held={held}
			filter={bus}
			chip={chip}
			project={project}
			name={name}
			version={version}
			pinned={pinned}
			open={open}
			type={type}
			picked={selection?.type === type ? selection.name : null}
			container={section}
			onType={showType}
			onOpen={() => {
				toggleTable(true);
				useMapLayout.setState({ split: true });
			}}
			onClose={() => {
				toggleTable(false);
				section.current?.focus();
				useMapLayout.setState({ split: false });
			}}
			onClearFilter={() => setFilter(null)}
			onFly={fly}
			onInspect={inspect}
		/>
	);
	const bounds = network.bounds ?? undefined;

	if (noWebGL) return <MapStatusNoWebGL />;
	return (
		<MapPane
			project={project}
			name={name}
			full={full}
			split={split}
			menuOpen={menuOpen}
			section={section}
			attachPane={attachPane}
			table={mapTable}
			onExitFull={exitFull}
		>
			<ErrorBoundary
				fallback={(error, reset) => (
					<ErrorBoundaryFallback
						title={t`The map could not be drawn`}
						hint={t`Try again, or switch to another tab.`}
						error={error}
						onRetry={reset}
						className="absolute inset-0 bg-background"
					/>
				)}
			>
				<MapViewDrawing
					network={network}
					hidden={kindsOff}
					selection={drawnSelection}
					filterFade={filterFade}
					tabType={split ? type : null}
					map={map}
					pane={pane}
					onEmpty={() => {
						if (selected !== undefined) onSelect(undefined);
					}}
					onChoose={(hit) => {
						const next = keyOf(hit);
						if (split) pick(next);
						else if (`${next.type}/${next.name}` === selected && inspected())
							onSelect(undefined);
						else inspect(next);
					}}
					onMenuOpen={setMenuOpen}
					canvas={{
						basemap,
						bounds,
						fitOptions,
						onResize: () => {
							if (!refit.current) return;
							refit.current = false;
							if (bounds) map.current?.fitBounds(bounds, fitOptions());
						},
						onIdle: followVersion,
						onLoad: () => {
							const linked = parseSelected(selected);
							if (basemap.attempt === 0 && !basemap.loaded && linked)
								inspect(linked);
							setBasemap((was) => ({ ...was, loaded: true }));
						},
						onError: (event: ErrorEvent) => {
							if (event.error?.name === "GPUInitializationError") {
								setNoWebGL(true);
								return;
							}
							const url = (event.error as Partial<AJAXError> | undefined)?.url;
							const styleFailed = Object.values(BASEMAP_STYLE).some(
								(style) => style === url,
							);
							if (basemap.failed) return;
							if (basemap.loaded && !styleFailed) {
								if (url?.startsWith(BASEMAP_ORIGIN))
									setBasemap((was) => ({ ...was, tilesFailed: true }));
								return;
							}
							if (section.current?.contains(document.activeElement))
								section.current.focus();
							setBasemap((was) => ({ ...was, failed: true }));
						},
					}}
					menu={{
						finalFocus: () =>
							useInspector
								.getState()
								.target?.container.querySelector<HTMLElement>("aside") ??
							section.current,
						container: section,
						project,
						name,
						pinned,
						onInspect: (hit) => inspect(keyOf(hit)),
						onShowInTable: (hit) =>
							useInspector.getState().guard(() => {
								const next = keyOf({ type: "buses", name: hit });
								pick(next);
								setFilter(next.name);
								useMapLayout.setState({ split: true });
								track("map_filtered");
							}),
						onSelect: (hit) =>
							useInspector.getState().guard(() => {
								const next = keyOf(hit);
								useInspector.getState().close();
								if (split) pick(next);
								else onSelect(`${next.type}/${next.name}`);
							}),
					}}
				/>
			</ErrorBoundary>
			<MapControls
				network={network}
				split={split}
				full={full}
				hidden={kindsOff}
				trigger={trigger}
				container={section}
				onHiddenChange={setKindsOff}
				onFull={full ? () => exitFull("button") : enterFull}
				onSplit={() => {
					refit.current = true;
				}}
			/>
			<MapStatus
				tilesFailed={basemap.failed || basemap.tilesFailed}
				unplotted={network.hidden}
				belowChip={Boolean(chip)}
				onRefreshRetry={
					onRefreshRetry &&
					(() => {
						section.current?.focus();
						onRefreshRetry();
					})
				}
				onRetry={() => {
					section.current?.focus();
					setBasemap((was) => ({
						attempt: was.attempt + 1,
						loaded: false,
						failed: false,
						tilesFailed: false,
					}));
				}}
			/>
			{chip && (
				<div
					className={cn(
						"pointer-events-none absolute top-3 z-10 flex max-w-64 min-w-0",
						inspecting
							? "end-111 @max-5xl:hidden"
							: "end-15 @max-2xl:top-17 @max-sm:max-w-40",
					)}
				>
					{chip}
				</div>
			)}
			<MapControlsZoom
				inspecting={inspecting}
				container={section}
				onZoomIn={() => map.current?.zoomIn()}
				onZoomOut={() => map.current?.zoomOut()}
				onFit={() => bounds && map.current?.fitBounds(bounds, fitOptions())}
			/>
		</MapPane>
	);
}

// The map's own drawing, under the boundary, so a throw in it leaves the table and controls.
function MapViewDrawing({
	network,
	hidden,
	selection,
	filterFade,
	tabType,
	map,
	pane,
	onEmpty,
	onChoose,
	onMenuOpen,
	canvas,
	menu,
}: Omit<Parameters<typeof useMapDrawing>[0], "zoom"> & {
	map: RefObject<MapRef | null>;
	pane: RefObject<HTMLDivElement | null>;
	onEmpty: () => void;
	onChoose: (next: Selection) => void;
	onMenuOpen: (open: boolean) => void;
	canvas: Omit<
		ComponentProps<typeof MapCanvas>,
		"map" | "drawn" | "live" | "cursor" | "mapEvents" | "onZoom"
	>;
	menu: Omit<ComponentProps<typeof MapMenu>, "menu">;
}) {
	const [zoom, setZoom] = useState(0);
	const { index, drawn } = useMapDrawing({
		network,
		zoom,
		hidden,
		selection,
		filterFade,
		tabType,
	});
	const pointer = useMapPointer({
		map,
		pane,
		network,
		drawn,
		lit: filterFade?.lit ?? null,
		onEmpty,
		onChoose,
	});
	useEffect(
		() => onMenuOpen(pointer.menu.open),
		[onMenuOpen, pointer.menu.open],
	);
	useEffect(() => () => onMenuOpen(false), [onMenuOpen]);
	return (
		<>
			<ContextMenu
				open={pointer.menu.open}
				onOpenChange={pointer.onMenuOpenChange}
			>
				<ContextMenuTrigger
					render={<div className="absolute inset-0" />}
					onTouchStart={pointer.onTouchStart}
				>
					<MapCanvas
						{...canvas}
						map={map}
						drawn={drawn}
						live={pointer.live}
						cursor={pointer.cursor}
						mapEvents={pointer.mapEvents}
						onZoom={setZoom}
						onIdle={() => {
							canvas.onIdle?.();
							pointer.rehover();
						}}
					/>
				</ContextMenuTrigger>
				<MapMenu {...menu} menu={pointer.menu.target} />
			</ContextMenu>
			{pointer.live && (
				<MapTooltip
					hover={pointer.live}
					network={network}
					index={index}
					container={pane}
				/>
			)}
		</>
	);
}
