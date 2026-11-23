import "maplibre-gl/dist/maplibre-gl.css";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
	Map as MapLibre,
	type MapRef,
	type PointLike,
} from "@vis.gl/react-maplibre";
import type { AJAXError } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import {
	type KeyboardEvent,
	type RefObject,
	useCallback,
	useMemo,
	useRef,
	useState,
} from "react";
import { TooltipButton } from "@/components/tooltip-button";
import {
	BASEMAP_FALLBACK,
	BASEMAP_INK,
	BASEMAP_STYLE,
	BUBBLE_ZOOM_STEPS,
	FIT_MAX_ZOOM,
	MAP_FONT_BOLD,
	MAX_ZOOM,
} from "@/features/map/constants";
import { type MapInk, MapLayers } from "@/features/map/map-layers";
import {
	clusterIndex,
	drawBadge,
	drawGlyph,
	type drawNetwork,
	drawZoom,
	fitPadding,
	quietBasemap,
} from "@/features/map/utils";
import {
	NetworkCrumb,
	ProjectCrumb,
	VersionBadge,
} from "@/features/shell/crumbs";
import tzIcon from "@/features/shell/tz-icon.svg";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import {
	LocateFixedIcon,
	Maximize2Icon,
	Minimize2Icon,
	MinusIcon,
	PlusIcon,
} from "@/ui/icons";

const BASEMAP_ORIGIN = new URL(BASEMAP_STYLE.light).origin;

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
	};
}

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

function trapTab(root: HTMLElement, event: KeyboardEvent<HTMLElement>) {
	const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
		(element) => element.tabIndex >= 0,
	);
	const first = all[0];
	const last = all.at(-1);
	const active = document.activeElement;
	if (event.shiftKey && (active === first || active === root)) {
		event.preventDefault();
		last?.focus();
	} else if (!event.shiftKey && active === last) {
		event.preventDefault();
		first?.focus();
	}
}

const KEEP_NONE = new Set<string>();

const PILL =
	"pointer-events-auto inline-flex h-9 items-center gap-2 rounded-full border border-border-strong bg-card text-sm shadow-float";

export function MapView({
	network,
	project,
	name,
}: {
	network: ReturnType<typeof drawNetwork>;
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const dark = useDarkMode();
	const [basemap, setBasemap] = useState({
		attempt: 0,
		loaded: false,
		failed: false,
		tilesFailed: false,
	});
	const unloaded = basemap.failed || basemap.tilesFailed;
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
	const [cursor, setCursor] = useState<string>();
	const pointer = useRef<PointLike | null>(null);
	const index = useMemo(() => clusterIndex(network, KEEP_NONE), [network]);
	const drawnZoom = index === null ? 0 : zoom;
	const drawn = useMemo(
		() => drawZoom(network, drawnZoom, index),
		[network, drawnZoom, index],
	);
	const pane = useRef<HTMLDivElement | null>(null);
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
		setZoom(Math.round(instance.getZoom()));
		instance.keyboard.disableRotation();
		instance.touchZoomRotate.disableRotation();
		instance.setMissingStyleImageResolver((id) => {
			const drawn = id.startsWith("badge|")
				? drawBadge(id.slice("badge|".length))
				: drawGlyph(id);
			if (drawn === null) return;
			const { image, ...options } = drawn;
			instance.addImage(id, image, options);
		});
		return () => {
			map.current = null;
			instance.setMissingStyleImageResolver(null);
		};
	}, []);
	const bounds = network.bounds ?? undefined;
	const hidden = network.hidden;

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
				if (!full) return;
				if (event.key === "Escape") exitFull();
				if (event.key === "Tab") trapTab(event.currentTarget, event);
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
			<div ref={pane} className={cn("relative flex-1", full && "border-t")}>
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
					attributionControl={{ compact: true }}
					style={{ position: "absolute", inset: 0 }}
					interactiveLayerIds={["bubbles"]}
					cursor={cursor}
					onMouseMove={(event) => {
						pointer.current = event.point;
						setCursor(event.features?.length ? "pointer" : undefined);
					}}
					onMouseOut={() => {
						pointer.current = null;
						setCursor(undefined);
					}}
					onIdle={() => {
						const ref = map.current;
						if (pointer.current === null || !ref?.getLayer("bubbles")) return;
						const hit = ref.queryRenderedFeatures(pointer.current, {
							layers: ["bubbles"],
						});
						setCursor(hit.length > 0 ? "pointer" : undefined);
					}}
					onZoom={(event) => setZoom(Math.round(event.viewState.zoom))}
					onClick={(event) => {
						const ref = map.current;
						if (!ref?.getLayer("bubbles")) return;
						const [bubble] = ref.queryRenderedFeatures(event.point, {
							layers: ["bubbles"],
						});
						const expansion = bubble?.properties.expansion;
						const now = ref.getZoom();
						if (
							bubble?.geometry.type !== "Point" ||
							typeof expansion !== "number" ||
							expansion <= now
						)
							return;
						ref.easeTo({
							center: bubble.geometry.coordinates as [number, number],
							zoom: Math.min(expansion, now + BUBBLE_ZOOM_STEPS),
						});
					}}
					onLoad={() => setBasemap((was) => ({ ...was, loaded: true }))}
					onError={(event) => {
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
					}}
				>
					<MapLayers drawn={drawn} ink={readInk()} />
				</MapLibre>
				<div className="absolute start-3 top-3 z-10 rounded-xl border bg-card p-1 shadow-float">
					<TooltipButton
						ref={trigger}
						variant="ghost"
						size="icon-lg"
						label={full ? t`Exit full view` : t`Full view`}
						aria-label={t`Full view`}
						side="right"
						container={section}
						aria-hidden={full || undefined}
						tabIndex={full ? -1 : undefined}
						onClick={full ? exitFull : enterFull}
					>
						{full ? <Minimize2Icon /> : <Maximize2Icon />}
					</TooltipButton>
				</div>
				<div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex flex-col items-center gap-2">
					<p role="status" className="sr-only">
						{unloaded && t`Map tiles didn't load`}
					</p>
					{unloaded && (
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
										tilesFailed: false,
									}));
								}}
							>
								{t`Retry`}
							</Button>
						</span>
					)}
					{hidden > 0 && (
						<span className={cn(PILL, "px-3.5")}>
							{t`${plural(hidden, {
								one: "# bus not shown",
								other: "# buses not shown",
							})}`}
						</span>
					)}
				</div>
				<div className="absolute end-3 top-3 z-10 flex flex-col gap-0.5 rounded-xl border bg-card p-1 shadow-float">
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
