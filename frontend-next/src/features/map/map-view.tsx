import "maplibre-gl/dist/maplibre-gl.css";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
	AttributionControl,
	type MapGeoJSONFeature,
	Map as MapLibre,
	type MapRef,
	type Point,
} from "@vis.gl/react-maplibre";
import type { PointLike } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { TooltipButton } from "@/components/tooltip-button";
import { useInspector } from "@/features/inspector/use-inspector";
import { drawGlyph, quietBasemap } from "@/features/map/basemap";
import {
	BASEMAP_FALLBACK,
	BASEMAP_INK,
	BASEMAP_STYLE,
	BUBBLE_ZOOM_STEPS,
	DIM,
	FIT_MAX_ZOOM,
	MAP_FONT,
	MAP_MIN_PX,
	MAP_TYPES,
	MAX_ZOOM,
	type MapKind,
	type MapType,
	PILL,
	TABLE_MAX,
	TABLE_PX,
} from "@/features/map/constants";
import { clusterIndex, drawZoom, holds } from "@/features/map/draw-zoom";
import { MapFilterChip } from "@/features/map/map-filter-chip";
import { type MapInk, MapLayers } from "@/features/map/map-layers";
import { MapLegend } from "@/features/map/map-legend";
import { MapMenu, type MapMenuTarget } from "@/features/map/map-menu";
import { MapTable } from "@/features/map/map-table";
import { type MapHover, MapTooltip } from "@/features/map/map-tooltip";
import {
	atBuses,
	type drawNetwork,
	selectedBuses,
	selectionOf,
} from "@/features/map/network";
import {
	parseSelected,
	revealSelection,
	type Selection,
	tableAt,
} from "@/features/map/selection";
import { ShowOnMap } from "@/features/map/show-on-map";
import { useMapLayout } from "@/features/map/use-map-layout";
import { useMapTable } from "@/features/map/use-map-table";
import { fitPadding, settleTable } from "@/features/map/utils";
import {
	NetworkCrumb,
	ProjectCrumb,
	VersionBadge,
} from "@/features/shell/crumbs";
import tzIcon from "@/features/shell/tz-icon.svg";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { trapTab } from "@/lib/trap-tab";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/ui/context-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import {
	LocateFixedIcon,
	Maximize2Icon,
	Minimize2Icon,
	MinusIcon,
	PlusIcon,
} from "@/ui/icons";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const mapLib = import("maplibre-gl").then((lib) => {
	lib.setWorkerUrl(workerUrl);
	return lib;
});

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
	};
}

const BANDS = new Set([
	"link-hits",
	"branch-hits",
	"merged-hits",
	"branch-selection",
	"link-selection",
]);
const POINTS = new Set(["buses", "bus-dots", "markers"]);
const HOVER_AS = new Map([
	["link-lines", "link-hits"],
	["branch-lines", "branch-hits"],
	["merged-lines", "merged-hits"],
	["transformer-symbols", "branch-hits"],
	["link-arrows", "link-hits"],
	["marker-counts", "markers"],
	["bus-dot-labels", "bus-dots"],
	["branch-selection", "branch-hits"],
	["branch-selected", "branch-hits"],
	["link-selection", "link-hits"],
	["link-selected", "link-hits"],
	["transformer-symbols-selected", "branch-hits"],
	["link-arrows-selected", "link-hits"],
	["bus-dots-kept", "bus-dots"],
	["bus-dot-labels-kept", "bus-dots"],
	["bus-kept", "buses"],
	["bus-selection", "buses"],
	["markers-kept", "markers"],
	["marker-counts-kept", "markers"],
]);
const ABOVE_BUBBLES = new Set([
	"branch-selection",
	"branch-selected",
	"link-selection",
	"link-selected",
	"transformer-symbols-selected",
	"link-arrows-selected",
	"bus-dots-kept",
	"bus-dot-labels-kept",
	"bus-kept",
	"bus-selection",
	"markers-kept",
	"marker-counts-kept",
]);
const INTERACTIVE = [
	"bubbles",
	"markers",
	"buses",
	"bus-dots",
	...HOVER_AS.keys(),
	...BANDS,
];
const CLICKABLE = new Set([
	"bubbles",
	"buses",
	"bus-dots",
	"markers",
	"branch-hits",
	"link-hits",
]);

type Hit = {
	above: boolean;
	band: boolean;
	layer: string;
	properties: Record<string, unknown>;
	feature: MapGeoJSONFeature;
};

function topHit(hits: Hit[]) {
	return (
		hits.find(({ layer }) => POINTS.has(layer)) ??
		hits.find(({ band }) => !band) ??
		hits[0]
	);
}

function readHits(
	drawn: ReturnType<typeof drawZoom>,
	features: MapGeoJSONFeature[],
	staleBubbles = false,
) {
	const hits = features
		.map((feature) => ({
			above: ABOVE_BUBBLES.has(feature.layer.id),
			band: BANDS.has(feature.layer.id),
			layer: HOVER_AS.get(feature.layer.id) ?? feature.layer.id,
			properties: feature.properties,
			feature,
		}))
		.filter(
			(hit) =>
				(staleBubbles && hit.layer === "bubbles") ||
				holds(drawn, hit.layer, hit.properties),
		);
	const bubble = hits.find(({ layer }) => layer === "bubbles");
	return bubble
		? (topHit(hits.filter(({ above }) => above)) ?? bubble)
		: topHit(hits);
}

export function MapView({
	network,
	project,
	name,
	version,
	pinned,
	selected,
	onSelect,
}: {
	network: ReturnType<typeof drawNetwork>;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	selected?: string;
	onSelect: (selected: string | undefined) => void;
}) {
	const { t } = useLingui();
	const dark = useDarkMode();
	const [basemap, setBasemap] = useState({
		attempt: 0,
		loaded: false,
		failed: false,
	});
	const [full, setFull] = useState(false);
	const [noWebGL, setNoWebGL] = useState(false);
	const section = useRef<HTMLElement | null>(null);
	const trigger = useRef<HTMLButtonElement | null>(null);
	const enterFull = () => {
		setFull(true);
		section.current?.focus();
	};
	const exitFull = () => {
		setFull(false);
		trigger.current?.focus();
	};
	const map = useRef<MapRef | null>(null);
	const [zoom, setZoom] = useState(0);
	const [hover, setHover] = useState<
		(MapHover & { drawn: ReturnType<typeof drawZoom> }) | null
	>(null);
	const pointer = useRef<Point | null>(null);
	const moved = useRef(false);
	const [kindsOff, setKindsOff] = useState<ReadonlySet<MapKind>>(new Set());
	const selection = useMemo(() => parseSelected(selected), [selected]);
	const keep = useMemo(
		() => selectedBuses(network, selection),
		[network, selection],
	);
	const index = useMemo(() => clusterIndex(network, keep), [network, keep]);
	const drawnZoom = index === null ? 0 : zoom;
	const split = useMapLayout((state) => state.split);
	const type = useMapTable((state) => state.type);
	const [chosen, setChosen] = useState<{
		bus: string;
		at: string | undefined;
	} | null>(null);
	const setFilter = (bus: string | null) =>
		setChosen(bus === null ? null : { bus, at: selected });
	const bus = chosen?.bus ?? null;
	const held = useMemo(
		() => bus !== null && network.ports.buses.some(({ name }) => name === bus),
		[network, bus],
	);
	const filtered = useMemo(
		() =>
			bus === null
				? null
				: new Map(
						MAP_TYPES.map((each) => [
							each,
							atBuses(network, each, new Set([bus])),
						]),
					),
		[network, bus],
	);
	if (chosen !== null && !held) setChosen(null);
	else if (chosen !== null && chosen.at !== selected)
		setChosen(
			selection === null || filtered?.get(selection.type)?.has(selection.name)
				? { ...chosen, at: selected }
				: null,
		);
	const filterFade = useMemo(
		() =>
			bus === null
				? null
				: { lit: new Set([bus]), fade: DIM.filter, edges: true },
		[bus],
	);
	const tabFade = useMemo(
		() =>
			split && type !== "buses"
				? {
						lit: new Set(network.ports[type].flatMap(({ buses }) => buses)),
						fade: DIM.tab,
						edges: false,
					}
				: null,
		[network, split, type],
	);
	const fade = filterFade ?? tabFade;
	const drawn = useMemo(
		() => drawZoom(network, drawnZoom, index, kindsOff, selection, fade, keep),
		[network, drawnZoom, index, kindsOff, selection, fade, keep],
	);
	const openInspector = useInspector((state) => state.open);
	const [menu, setMenu] = useState<{
		open: boolean;
		target: MapMenuTarget | null;
	}>({ open: false, target: null });
	const inspecting = useInspector((state) => state.target !== null);
	const live = hover?.drawn === drawn ? hover : null;
	const pane = useRef<HTMLDivElement | null>(null);
	const attachPane = useCallback((element: HTMLDivElement | null) => {
		pane.current = element;
		if (element === null) return;
		return () => {
			pane.current = null;
			const { target, close } = useInspector.getState();
			if (target?.container === element) close();
		};
	}, []);
	const hoverAt = (point: Point, features: MapGeoJSONFeature[]) => {
		const hit = readHits(drawn, features);
		setHover(
			hit === undefined
				? null
				: {
						layer: hit.layer,
						properties: hit.properties,
						x: point.x,
						y: point.y,
						width: pane.current?.clientWidth ?? 0,
						height: pane.current?.clientHeight ?? 0,
						drawn,
					},
		);
	};
	const fitOptions = () => ({
		padding: fitPadding(
			pane.current?.clientWidth ?? 0,
			pane.current?.clientHeight ?? 0,
		),
		maxZoom: FIT_MAX_ZOOM,
	});
	const attach = useCallback((ref: MapRef | null) => {
		map.current = ref;
		if (ref === null) return;
		const instance = ref.getMap();
		setZoom(Math.floor(instance.getZoom()));
		instance.keyboard.disableRotation();
		instance.touchZoomRotate.disableRotation();
		const controls = instance
			.getContainer()
			.querySelector(".maplibregl-control-container");
		const keepBrowserMenu = (event: Event) => event.stopPropagation();
		controls?.addEventListener("contextmenu", keepBrowserMenu);
		instance.setMissingStyleImageResolver((id) => {
			const glyph = drawGlyph(id);
			if (glyph !== null)
				instance.addImage(id, glyph.image, { pixelRatio: glyph.pixelRatio });
		});
		return () => {
			map.current = null;
			instance.setMissingStyleImageResolver(null);
			controls?.removeEventListener("contextmenu", keepBrowserMenu);
		};
	}, []);
	const pickAt = (
		point: PointLike,
	):
		| { bubble: MapGeoJSONFeature }
		| { hit: NonNullable<ReturnType<typeof readHits>> }
		| { merged: true }
		| null => {
		const ref = map.current;
		if (ref === null) return null;
		const present = INTERACTIVE.filter((id) => ref.getLayer(id));
		const hit =
			present.length === 0
				? undefined
				: readHits(
						drawn,
						ref.queryRenderedFeatures(point, { layers: present }),
						true,
					);
		if (hit === undefined) return null;
		if (hit.layer === "bubbles") return { bubble: hit.feature };
		if (hit.layer === "merged-hits") return { merged: true };
		return { hit };
	};
	const spotOf = (hit: {
		layer: string;
		properties: Record<string, unknown>;
	}) =>
		hit.layer === "buses" || hit.layer === "bus-dots"
			? network.spotById.get(String(hit.properties.name ?? ""))
			: undefined;
	const zoomInto = (bubble: MapGeoJSONFeature) => {
		const ref = map.current;
		const expansion = bubble.properties.expansion;
		const now = ref?.getZoom() ?? 0;
		if (
			ref === null ||
			bubble.geometry.type !== "Point" ||
			typeof expansion !== "number" ||
			expansion <= now
		)
			return;
		ref.easeTo({
			center: bubble.geometry.coordinates as [number, number],
			zoom: Math.min(expansion, now + BUBBLE_ZOOM_STEPS),
		});
	};
	const inspect = (next: Selection) => {
		if (pane.current)
			openInspector({
				project,
				name,
				version,
				pinned,
				container: pane.current,
				returnFocus: section.current ?? pane.current,
				onClose: () => {
					onSelect(undefined);
					section.current?.focus();
				},
			});
		const encoded = `${next.type}/${next.name}`;
		if (encoded !== selected) onSelect(encoded);
	};
	const menuAt = (event: Event | undefined): MapMenuTarget | null => {
		const rect = map.current?.getContainer().getBoundingClientRect();
		const point =
			event && "touches" in event
				? (event as TouchEvent).touches[0]
				: (event as MouseEvent | undefined);
		if (point === undefined || rect === undefined) return null;
		const at = { x: point.clientX, y: point.clientY };
		const picked = pickAt([at.x - rect.left, at.y - rect.top]);
		if (picked === null || "merged" in picked) return null;
		if ("bubble" in picked)
			return {
				at,
				kind: "bubble",
				title: network.format.buses(Number(picked.bubble.properties.buses)),
				onZoom: () => zoomInto(picked.bubble),
			};
		const spot = spotOf(picked.hit);
		if (spot && spot.names.length > 1)
			return {
				at,
				kind: "spot",
				names: spot.names,
				title: network.format.buses(spot.names.length),
			};
		const selection = selectionOf(
			network,
			picked.hit.layer,
			picked.hit.properties,
		);
		return selection && { at, kind: "component", selection };
	};
	const height = useMapLayout((state) => state.height);
	const table = useRef<PanelImperativeHandle | null>(null);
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
		useMapTable.setState({ type: next, reveal: null });
		useMapLayout.setState({ split: true });
	};
	const pick = (next: Selection) => {
		const encoded = `${next.type}/${next.name}`;
		if (bus !== null && !filtered?.get(next.type)?.has(next.name))
			setFilter(null);
		revealSelection(encoded, tableAt({ project, name, version: pinned }));
		if (encoded !== selected) onSelect(encoded);
	};
	const fly = (next: Selection) => {
		useInspector.getState().close();
		onSelect(`${next.type}/${next.name}`);
		const buses = new Set(
			network.ports[next.type].find(({ name }) => name === next.name)?.buses,
		);
		const points = network.spots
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
			{ ...fitOptions(), maxZoom: Math.max(FIT_MAX_ZOOM, ref.getZoom()) },
		);
	};
	const mapTable = (open: boolean) => (
		<MapTable
			count={(each) => filtered?.get(each)?.size ?? network.counts[each]}
			rowsAt={filtered?.get(type) ?? null}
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
			onOpen={() => useMapLayout.setState({ split: true })}
			onClose={() => {
				section.current?.focus();
				useMapLayout.setState({ split: false });
			}}
			onFly={fly}
			onInspect={inspect}
		/>
	);
	const bounds = network.bounds ?? undefined;
	const unplotted = network.hidden;

	if (noWebGL)
		return (
			<Empty className="pb-24">
				<EmptyHeader>
					<EmptyTitle>{t`This device can't draw the map`}</EmptyTitle>
					<EmptyDescription>
						{t`Turn on hardware acceleration in your browser's settings, then reload the page.`}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	return (
		<section
			ref={section}
			tabIndex={-1}
			{...(full && { role: "dialog", "aria-modal": true })}
			aria-label={full ? t`Map, full view` : t`Network map`}
			onKeyDown={(event) => {
				if (event.key === "Escape" && !menu.open) {
					const open = useInspector.getState().target;
					if (open) open.onClose();
					else if (full) exitFull();
				}
				if (full && event.key === "Tab") trapTab(event.currentTarget, event);
			}}
			className={cn(
				"flex flex-1 flex-col bg-background outline-none",
				full && "fixed inset-0 z-50",
			)}
		>
			{full && (
				<MapViewBar
					project={project}
					name={name}
					container={section}
					onExit={exitFull}
				/>
			)}
			<ResizablePanelGroup
				orientation="vertical"
				className={cn("min-h-0 flex-1", full && "border-t")}
				onLayoutChanged={(layout, meta) => {
					const size = table.current?.getSize();
					const share = layout["table-pane"];
					if (!meta.isUserInteraction || !size || share === undefined) return;
					const settled = settleTable(
						(share / size.asPercentage) * size.inPixels,
					);
					if (settled.split === false) {
						table.current?.resize(TABLE_PX.default);
						section.current?.focus();
					}
					useMapLayout.setState(settled);
				}}
			>
				<ResizablePanel id="map-pane" minSize={MAP_MIN_PX} className="flex">
					<div ref={attachPane} className="@container relative flex-1">
						<ContextMenu
							open={menu.open}
							onOpenChange={(open, details) => {
								if (!open) setMenu((was) => ({ ...was, open: false }));
								else {
									const touch = details.event && "touches" in details.event;
									const target =
										touch && moved.current ? null : menuAt(details.event);
									if (target) setMenu({ open: true, target });
								}
							}}
						>
							<ContextMenuTrigger
								render={<div className="absolute inset-0" />}
								onTouchStart={() => {
									moved.current = false;
								}}
							>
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
											? { url: url.replace(`${MAP_FONT},`, "") }
											: undefined
									}
									locale={{
										"Map.Title": t`Map`,
										"AttributionControl.ToggleAttribution": t`Toggle attribution`,
										"AttributionControl.MapFeedback": t`Map feedback`,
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
									attributionControl={false}
									style={{ position: "absolute", inset: 0 }}
									interactiveLayerIds={INTERACTIVE}
									cursor={
										live && CLICKABLE.has(live.layer) ? "pointer" : undefined
									}
									onMouseMove={(event) => {
										pointer.current = event.point;
										if (event.originalEvent.buttons !== 0) setHover(null);
										else hoverAt(event.point, event.features ?? []);
									}}
									onMouseDown={() => setHover(null)}
									onMouseUp={(event) => {
										pointer.current = event.point;
									}}
									onMouseOut={() => {
										pointer.current = null;
										setHover(null);
									}}
									onMoveStart={() => {
										moved.current = true;
										setHover(null);
									}}
									onIdle={() => {
										const open = useInspector.getState().target;
										if (
											open?.project === project &&
											open.name === name &&
											open.version !== version
										)
											openInspector({ ...open, version });
										const ref = map.current;
										if (pointer.current === null || ref === null) return;
										hoverAt(
											pointer.current,
											ref.queryRenderedFeatures(pointer.current, {
												layers: INTERACTIVE.filter((id) => ref.getLayer(id)),
											}),
										);
									}}
									onZoom={(event) => setZoom(Math.floor(event.viewState.zoom))}
									onClick={(event) => {
										const picked = pickAt(event.point);
										if (picked === null) {
											if (selected !== undefined) onSelect(undefined);
											return;
										}
										if ("merged" in picked) return;
										if ("bubble" in picked) {
											zoomInto(picked.bubble);
											return;
										}
										const spot = spotOf(picked.hit);
										if (spot && spot.names.length > 1) {
											const target = menuAt(event.originalEvent);
											if (target) setMenu({ open: true, target });
											return;
										}
										const next = selectionOf(
											network,
											picked.hit.layer,
											picked.hit.properties,
										);
										if (next === null) return;
										if (split) {
											pick(next);
											return;
										}
										const inspected =
											useInspector.getState().target?.container ===
											pane.current;
										if (`${next.type}/${next.name}` === selected && inspected)
											onSelect(undefined);
										else inspect(next);
									}}
									onLoad={() => {
										const linked = parseSelected(selected);
										if (basemap.attempt === 0 && !basemap.loaded && linked)
											inspect(linked);
										setBasemap((was) => ({ ...was, loaded: true }));
									}}
									onError={(event) => {
										if (event.error?.name === "GPUInitializationError") {
											setNoWebGL(true);
											return;
										}
										if (basemap.loaded || basemap.failed) return;
										if (section.current?.contains(document.activeElement))
											section.current.focus();
										setBasemap((was) => ({ ...was, failed: true }));
									}}
								>
									<AttributionControl position="bottom-left" compact />
									<MapLayers drawn={drawn} ink={readInk()} hovered={live} />
								</MapLibre>
							</ContextMenuTrigger>
							<MapMenu
								menu={menu.target}
								finalFocus={() =>
									useInspector
										.getState()
										.target?.container.querySelector<HTMLElement>("aside") ??
									section.current
								}
								container={section}
								project={project}
								name={name}
								pinned={pinned}
								onInspect={inspect}
								onShowInTable={(bus) => {
									pick({ type: "buses", name: bus });
									setFilter(bus);
									useMapLayout.setState({ split: true });
								}}
								onSelect={(next) => {
									useInspector.getState().close();
									if (split) pick(next);
									else onSelect(`${next.type}/${next.name}`);
								}}
							/>
						</ContextMenu>
						{live && (
							<MapTooltip
								hover={live}
								network={network}
								index={index}
								container={pane}
							/>
						)}
						<div className="absolute start-3 top-3 z-10 flex gap-2">
							<div className="rounded-xl border bg-card p-1 shadow-float">
								<ToggleGroup
									aria-label={t`Layout`}
									className="h-10 rounded-lg"
									value={[split ? "split" : "map"]}
									onValueChange={([next]) => {
										if (next !== undefined)
											useMapLayout.setState({ split: next === "split" });
									}}
								>
									<ToggleGroupItem value="map" title={t`Map only`}>
										{t`Map`}
									</ToggleGroupItem>
									<ToggleGroupItem
										value="split"
										title={t`Map above, table below`}
									>
										{t`Split`}
									</ToggleGroupItem>
								</ToggleGroup>
							</div>
							<div className="flex gap-1 rounded-xl border bg-card p-1 shadow-float">
								<ShowOnMap
									hidden={kindsOff}
									onHiddenChange={setKindsOff}
									container={section}
								/>
								<MapLegend network={network} container={section} />
								<TooltipButton
									ref={trigger}
									variant="ghost"
									size="icon-lg"
									label={full ? t`Exit full view` : t`Full view`}
									aria-label={t`Full view`}
									side="bottom"
									container={section}
									aria-hidden={full || undefined}
									tabIndex={full ? -1 : undefined}
									onClick={full ? exitFull : enterFull}
								>
									{full ? <Minimize2Icon /> : <Maximize2Icon />}
								</TooltipButton>
							</div>
						</div>
						<div
							className={cn(
								"pointer-events-none absolute inset-x-0 top-3 z-10 flex flex-col items-center gap-2 @max-xl:top-18",
								chip && "@max-xl:top-29",
							)}
						>
							<p role="status" className="sr-only">
								{basemap.failed && t`Map tiles didn't load`}
							</p>
							{basemap.failed && (
								<span className={cn(PILL, "ps-3.5 pe-1.5")}>
									<span aria-hidden>{t`Map tiles didn't load`}</span>
									<Button
										variant="ghost"
										size="sm"
										className="rounded-full"
										onClick={() => {
											section.current?.focus();
											setBasemap((was) => ({
												attempt: was.attempt + 1,
												loaded: false,
												failed: false,
											}));
										}}
									>
										{t`Retry`}
									</Button>
								</span>
							)}
							{unplotted > 0 && (
								<span className={cn(PILL, "px-3.5")}>
									{t`${plural(unplotted, {
										one: "# bus not shown",
										other: "# buses not shown",
									})}`}
								</span>
							)}
						</div>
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
						<div
							className={cn(
								"pointer-events-none absolute top-3 z-10 flex items-start gap-2 transition-all ease-out-quint motion-reduce:transition-none",
								inspecting
									? "end-99 duration-450 @max-md:end-auto @max-md:start-3 @max-md:top-18 @max-md:z-30 @max-sm:hidden"
									: "end-3 duration-400",
							)}
						>
							<div className="pointer-events-auto flex flex-col gap-0.5 rounded-xl border bg-card p-1 shadow-float">
								<TooltipButton
									variant="ghost"
									size="icon"
									label={t`Zoom in`}
									side="left"
									container={section}
									onClick={() => map.current?.zoomIn()}
								>
									<PlusIcon />
								</TooltipButton>
								<TooltipButton
									variant="ghost"
									size="icon"
									label={t`Zoom out`}
									side="left"
									container={section}
									onClick={() => map.current?.zoomOut()}
								>
									<MinusIcon />
								</TooltipButton>
								<TooltipButton
									variant="ghost"
									size="icon"
									label={t`Fit to network`}
									side="left"
									container={section}
									onClick={() =>
										bounds && map.current?.fitBounds(bounds, fitOptions())
									}
								>
									<LocateFixedIcon />
								</TooltipButton>
							</div>
						</div>
					</div>
				</ResizablePanel>
				{split && (
					<>
						<ResizableHandle
							withHandle
							aria-label={t`Resize table`}
							title={t`Drag to resize · double-click to reset`}
							disableDoubleClick
							onDoubleClick={() => {
								table.current?.resize(TABLE_PX.default);
								useMapLayout.setState({ height: TABLE_PX.default });
							}}
						/>
						<ResizablePanel
							id="table-pane"
							panelRef={table}
							defaultSize={height}
							minSize={TABLE_PX.min}
							maxSize={TABLE_MAX}
							groupResizeBehavior="preserve-pixel-size"
							className="flex flex-col"
						>
							{mapTable(true)}
						</ResizablePanel>
					</>
				)}
			</ResizablePanelGroup>
			{!split && mapTable(false)}
		</section>
	);
}

function MapViewBar({
	project,
	name,
	container,
	onExit,
}: {
	project: string;
	name: string;
	container: RefObject<HTMLElement | null>;
	onExit: () => void;
}) {
	const { t } = useLingui();
	return (
		<div className="flex h-12 shrink-0 items-center gap-2 px-3">
			<div className="flex min-w-0 flex-1 items-center gap-2">
				<Link
					to="/"
					aria-label={t`Conductor`}
					className="flex size-8 shrink-0 items-center justify-center rounded-sm hover:bg-accent"
				>
					<img
						src={tzIcon}
						alt=""
						className="size-5.5 dark:brightness-0 dark:invert"
					/>
				</Link>
				<ProjectCrumb project={project} inNetwork container={container} />
				<NetworkCrumb project={project} name={name} container={container} />
				<VersionBadge project={project} name={name} container={container} />
				<span
					aria-hidden
					className="shrink-0 text-xl font-extralight text-border-strong"
				>
					/
				</span>
				<span className="shrink-0 px-2.5 text-sm font-medium">{t`Map`}</span>
			</div>
			<TooltipButton
				variant="ghost"
				label={t`Exit full view (Esc)`}
				aria-label={undefined}
				side="bottom"
				container={container}
				onClick={onExit}
			>
				<Minimize2Icon />
				{t`Exit full view`}
			</TooltipButton>
		</div>
	);
}
