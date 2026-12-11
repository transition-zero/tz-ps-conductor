import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import type { LngLatBoundsLike } from "@vis.gl/react-maplibre";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";
import {
	ChartStoreContext,
	ChartTimeWindow,
	createChartStore,
	formatWindow,
	openingWindow,
	type Resolution,
} from "@/components/chart";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import { DAY, formatLabel, snapshotStep } from "@/components/chart/time";
import { TOOLTIP_GAP_PX } from "@/features/map/constants";
import type {
	MapCardBusClick,
	MapCardHover,
} from "@/features/map/map-card-canvas";
import { MapChunkBoundary } from "@/features/map/map-chunk-boundary";
import { type MapData, networkMapQueryOptions } from "@/features/map/map-reads";
import {
	type Network as DrawnNetwork,
	drawNetwork,
	hasCoordinates,
} from "@/features/map/network";
import type { MapResults } from "@/features/map/results";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel } from "@/features/networks/utils";
import type { CardSearch } from "@/features/shell/tab-links";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { HEADER_LABEL, ZOOM_PAUSE } from "@/features/visualisation/constants";
import type { CustomiseCatalogue } from "@/features/visualisation/customise";
import {
	BOTH,
	busValueName,
	type LayerData,
	layerReads,
	MAP_VIEWS,
	type MapRead,
	mapTitle,
	meanPerStep,
	rampColour,
	rampGradient,
	type Scale,
	scaled,
	valueName,
} from "@/features/visualisation/map-views";
import { MeritFacet } from "@/features/visualisation/merit-facet";
import { type BusUnits, unitsAt } from "@/features/visualisation/merit-order";
import type {
	BranchView,
	BusView,
	MapCard as MapCardModel,
	MapValue,
} from "@/features/visualisation/model";
import {
	type LinkedMapFrame,
	type MapBounds,
	type MapPick,
	useLinkedMaps,
} from "@/features/visualisation/use-linked-map";
import {
	SPEEDS,
	useMapPlayback,
} from "@/features/visualisation/use-map-playback";
import { useMapReads } from "@/features/visualisation/use-map-reads";
import { useMeritOrder } from "@/features/visualisation/use-merit-order";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	readsResults,
	shapeOf,
	typesRead,
} from "@/features/visualisation/utils";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useDebounced } from "@/hooks/use-debounced";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ArrowLeftIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	FunnelIcon,
	MapIcon,
	Maximize2Icon,
	PauseIcon,
	PlayIcon,
	SlidersHorizontal,
	XIcon,
} from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const MapCardCanvas = lazy(() =>
	import("@/features/map/map-card-canvas").then(({ MapCardCanvas }) => ({
		default: MapCardCanvas,
	})),
);

const unitKey = ({ values }: { values: Map<string, unknown> }) => {
	const keys = [...values.keys()];
	const lines = keys.some((key) => key.startsWith("line "));
	const links = keys.some((key) => key.startsWith("link "));
	return lines && links ? BOTH : lines ? "line " : "link ";
};
// How many colours a bus can take, each drawn once as an image.
const BUS_COLOURS = 64;

// A view's name reads in lower case after "Mean"; a name its author gave keeps its case.
const meanName = (value: MapValue<BranchView | BusView>, name: string) =>
	"view" in value ? name.toLocaleLowerCase() : name;
const HOUR = 3_600_000;
const COMPACT_COLS = 8;
const NO_STARTS: number[] = [];

type Layer = "branches" | "buses";

const at = (series: readonly (number | null)[] | undefined, step: number) =>
	series === undefined
		? undefined
		: series.length === 1
			? series[0]
			: series[step];

function highest(
	keys: Iterable<string>,
	values: Map<string, (number | null)[]>,
	step: number,
): [string, number] | undefined {
	let top: [string, number] | undefined;
	for (const key of keys) {
		const value = at(values.get(key), step);
		if (value != null && (top === undefined || value > top[1]))
			top = [key, value];
	}
	return top;
}

export interface MapCardProps {
	network: Network;
	card: MapCardModel;
	catalogue: CustomiseCatalogue;
	handle?: ReactNode;
	menu?: ReactNode;
	/** Opens the editor; a card in the editor has none. */
	onEdit?: (search?: CardSearch) => void;
	/** The way to solve, where the user can: the latest version, with edit access. */
	solve?: ReactNode;
	/** Adds a bus to the merit order cards that follow this map. */
	onShowMeritOrder?: (bus: string) => void;
	/** Whether a dock beside the dashboard plays the timeline while it is linked. */
	docked?: boolean;
}

export function MapCard({
	network,
	card,
	catalogue,
	handle,
	menu,
	onEdit,
	solve,
	onShowMeritOrder,
	docked = false,
}: MapCardProps) {
	const { t, i18n } = useLingui();
	const titleId = useId();
	const dark = useDarkMode();
	const still = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [nearRef, near] = useNearViewport<HTMLElement>(true);
	const [seenRef, seen] = useNearViewport<HTMLElement>(true, "0px");
	const cardRef = useCallback(
		(node: HTMLElement | null) => {
			nearRef(node);
			seenRef(node);
		},
		[nearRef, seenRef],
	);
	const { project, name } = network;
	const period = network.timesteps ?? [];
	const counts = network.component_counts ?? {};
	const mapped = catalogue.framework.some(
		({ url_token }) => url_token === "buses",
	);
	const title = mapTitle(i18n, card);
	const compact = card.cols < COMPACT_COLS;

	const map = useQuery({
		...networkMapQueryOptions(project, name, network.version_id ?? undefined),
		enabled: mapped && near && (counts.buses ?? 0) > 0,
	});
	const drawnNetwork = useMemo(
		() =>
			map.data === undefined
				? null
				: drawNetwork(map.data, {
						count: (count) => i18n.number(count),
						buses: (count) =>
							t`${plural(count, { one: "# bus", other: "# buses" })}`,
					}),
		[map.data, i18n, t],
	);

	// The page's window is the card's home; a new one replaces the card's own zoom.
	const { conditions, window: pageWindow } = usePageFilter();
	const pageKey = JSON.stringify(pageWindow);
	// A page window over the whole period opens on the first week, as no window does.
	const opening =
		pageWindow && pageWindow.length < period.length
			? pageWindow
			: openingWindow(period);
	const [mounted, setMounted] = useState(() => ({
		key: pageKey,
		store: createChartStore(opening, pageWindow),
	}));
	let store = mounted.store;
	if (mounted.key !== pageKey) {
		store = createChartStore(opening, pageWindow);
		setMounted({ key: pageKey, store });
	}
	const shownWindow = useStore(store, (state) => state.window);
	const asked = useDebounced(shownWindow, ZOOM_PAUSE);

	const varies = useCallback(
		(expression: string) =>
			shapeOf(
				expression,
				catalogue.descriptions,
				catalogue.measures,
				catalogue.builtIns,
			)?.time === true,
		[catalogue],
	);
	const typeOf = (expression: string) => {
		const [only, ...more] = typesRead(expression);
		return more.length === 0 && (only === "Line" || only === "Link")
			? only
			: undefined;
	};
	const typeToken = (type: string) =>
		catalogue.framework.find(({ component_type }) => component_type === type)
			?.url_token ?? "";
	// Counted unfiltered from the map's own data, so reads wait for it.
	const mapCounts = drawnNetwork?.counts as Record<string, number> | undefined;
	const series = (read: MapRead) =>
		mapCounts?.[read.by === "bus" ? "buses" : typeToken(read.type)] ?? 0;
	const marginalUnit =
		catalogue.descriptions
			.find(({ component_type }) => component_type === "Bus")
			?.fields.find(({ name }) => name === "marginal_price")?.unit ?? null;
	const reads = (layer: Layer, value: MapValue<BranchView | BusView> | null) =>
		value === null
			? null
			: {
					value,
					unitOf: (answered: string | null) =>
						"view" in value
							? value.view === "average-price"
								? marginalUnit
								: answered
							: (value.formula.unit ?? answered),
					// The server refuses a formula over a type the network holds none of, as
					// Line on a network of links only.
					reads: layerReads(layer, value, card.buses, varies, typeOf).filter(
						(read) => mapCounts === undefined || series(read) > 0,
					),
					results:
						"view" in value
							? !MAP_VIEWS[value.view].input
							: readsResults(value.formula.expression, catalogue.descriptions),
				};
	const layers = {
		branches: reads("branches", card.branches),
		buses: reads("buses", card.buses?.value ?? null),
	};
	const [strip, setStrip] = useState<HTMLDivElement | null>(null);
	const loaded = useMapReads({
		network,
		layers,
		window: asked,
		conditions,
		series,
		enabled: near && mapped && mapCounts !== undefined,
		stripWidth: strip?.clientWidth || 600,
	});

	const { status: branchStatus, data: branchData } = loaded.branches;
	const { status: busStatus, data: busData } = loaded.buses;
	const busValue = card.buses?.value ?? null;
	const playing = [branchData, busData].find((data) => data?.plays);
	const { resolution } = loaded;
	const starts = playing?.starts ?? NO_STARTS;
	const stepCount = starts.length;
	const {
		step: shownStep,
		running,
		advancing,
		toggle,
		goTo,
		speed,
		setSpeed,
		linked,
	} = useMapPlayback({
		steps: stepCount,
		starts,
		window: [pageKey, shownWindow],
		frame: [pageKey, loaded.window],
		seen,
		link: { key: `${project}/${name}` },
	});

	const publish = useLinkedMaps((state) => state.publish);
	const drop = useLinkedMaps((state) => state.drop);
	const cardId = card.id;
	const loadedWindow = loaded.window;
	useEffect(() => {
		publish(cardId, {
			network: drawnNetwork,
			window: loadedWindow,
			resolution,
			plays: playing !== undefined,
			step: shownStep,
			starts,
		});
	}, [
		publish,
		cardId,
		drawnNetwork,
		loadedWindow,
		resolution,
		playing,
		shownStep,
		starts,
	]);
	useEffect(() => () => drop(cardId), [drop, cardId]);
	const shownBounds = useRef("");
	const onView = useCallback(
		(bounds: MapBounds) => {
			const key = JSON.stringify(bounds);
			if (key === shownBounds.current) return;
			shownBounds.current = key;
			publish(cardId, { bounds });
		},
		[publish, cardId],
	);

	// The dot clicked on the map, the bus picked from it, and whether its merit order is open.
	// Keyed by the network rather than the card, so a card drawn again under a new id, as
	// when its dashboard is first saved, still finds the bus picked on it.
	const pickKey = `${project}/${name}`;
	const clicked = useLinkedMaps((state) => state.picks[pickKey] ?? null);
	const setPick = useLinkedMaps((state) => state.setPick);
	const setClicked = useCallback(
		(pick: MapPick | null | ((held: MapPick | null) => MapPick | null)) =>
			setPick(pickKey, pick),
		[setPick, pickKey],
	);
	const onBusClick = useCallback(
		(click: MapCardBusClick) =>
			setClicked(
				click && {
					...click,
					chosen: click.names.length === 1 ? (click.names[0] ?? null) : null,
					open: false,
				},
			),
		[setClicked],
	);
	const panelUnits =
		clicked?.open && clicked.chosen !== null && map.data
			? unitsAt(map.data, clicked.chosen)
			: undefined;
	const fanned =
		clicked !== null &&
		clicked.chosen === null &&
		clicked.names.length > 1 &&
		clicked.names.length <= FAN_MOST;
	useEffect(() => {
		if (!clicked) return;
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") setClicked(null);
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [clicked, setClicked]);
	const shownFrame: LinkedMapFrame = {
		network: drawnNetwork,
		bounds: null,
		window: loadedWindow,
		resolution,
		plays: playing !== undefined,
		step: shownStep,
		starts,
	};

	const results = useMemo((): MapResults | undefined => {
		if (!branchData && !busData) return undefined;
		const now = (held: Map<string, (number | null)[]>) => {
			const values = new Map<string, number>();
			for (const [key, series] of held) {
				const value = at(series, shownStep);
				if (value != null) values.set(key, value);
			}
			return values;
		};
		const colour = (scale: Scale | null) => (value: number) =>
			rampColour(
				dark,
				!scale
					? 0
					: scale.low === scale.high
						? value > scale.high
							? 1
							: 0
						: scaled(scale, value),
			);
		const busColour = (scale: Scale | null) => (value: number) =>
			rampColour(
				dark,
				scale
					? Math.round(scaled(scale, value) * BUS_COLOURS) / BUS_COLOURS
					: 0,
			);
		return {
			branches: branchData
				? {
						values: now(branchData.values),
						flows: branchData.flows && now(branchData.flows),
						largestFlow: branchData.largestFlow,
						merge: branchData.merge,
					}
				: null,
			buses: busData ? now(busData.values) : null,
			branchColour: colour(branchData?.scale ?? null),
			busColour: busColour(busData?.scale ?? null),
			dots: !still,
			moving: advancing,
		};
	}, [branchData, busData, shownStep, dark, still, advancing]);

	const bucketed = playing !== undefined && loaded.bucketed;
	const hourly = snapshotStep(period) === HOUR;
	const stepWords: Record<Resolution, string> = {
		"as-modelled": hourly
			? t`hourly, ${plural(stepCount, { one: "# step", other: "# steps" })}`
			: t`as modelled, ${plural(stepCount, { one: "# step", other: "# steps" })}`,
		daily: t`daily means, ${plural(stepCount, { one: "# step", other: "# steps" })}`,
		weekly: t`weekly means, ${plural(stepCount, { one: "# step", other: "# steps" })}`,
		monthly: t`monthly means, ${plural(stepCount, { one: "# step", other: "# steps" })}`,
	};
	const loadingView = branchData?.loading === true;
	const what = loadingView
		? t`Loading against each branch’s usable limit in the direction of flow`
		: [branchData, busData]
				.flatMap((data) => (data ? [valueName(i18n, data.value)] : []))
				.join(" · ");
	const windowText = formatWindow(i18n, period, loaded.window);
	const caption = playing
		? `${what} · ${stepWords[resolution]}`
		: branchData || busData
			? [
					windowText ? t`${what}, over ${windowText}` : what,
					t`Nothing shown varies over time, so there is no timeline`,
				].join(" · ")
			: undefined;

	const number = (value: number, digits = 2) =>
		i18n.number(value, {
			maximumFractionDigits: Math.abs(value) >= 100 ? 0 : digits,
		});
	const formatted = (data: LayerData, key: string, value: number) => {
		if (data.loading)
			return t`${i18n.number(value * 100, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
		const unit = data.unit(key);
		return unit ? `${number(value)} ${unit}` : number(value);
	};
	// Inside a sentence, as "Busiest now: link 6640 at 100.0 %".
	const branchNoun = (key: string) => {
		const name = key.slice(5);
		return key.startsWith("line ") ? t`line ${name}` : t`link ${name}`;
	};
	let busiest: { key: string; text: string } | undefined;
	if (loadingView && branchData?.plays) {
		const top = highest(branchData.values.keys(), branchData.values, shownStep);
		if (top) {
			const branch = branchNoun(top[0]);
			const value = formatted(branchData, top[0], top[1]);
			const text = !bucketed
				? t`Busiest now: ${branch} at ${value}`
				: resolution === "daily"
					? t`Busiest that day: ${branch} at ${value}`
					: resolution === "weekly"
						? t`Busiest that week: ${branch} at ${value}`
						: t`Busiest that month: ${branch} at ${value}`;
			busiest = { key: top[0], text };
		}
	}

	const [merging, setMerging] = useState(false);
	const [noWebGL, setNoWebGL] = useState(false);
	// A card drawn again, as when its dashboard is first saved, opens where it was.
	const view = useRef<LngLatBoundsLike | null>(
		useLinkedMaps.getState().frames[card.id]?.bounds ?? null,
	);
	const locate = useRef<((key: string) => void) | null>(null);
	const pickerRef = useRef<HTMLDivElement>(null);
	const pickDates = () => pickerRef.current?.querySelector("button")?.click();
	const datesShown = formatWindow(i18n, period, null) !== undefined;

	const statuses = [
		card.branches && { value: card.branches, status: branchStatus },
		busValue && { value: busValue, status: busStatus },
	].filter((each) => !!each);
	const drawing = statuses.some(({ status }) => status.status === "ready");
	let overlay: ReactNode = null;
	const reasons: string[] = [];
	const noResults = statuses.filter(
		({ status }) => status.status === "no-results",
	);
	const refused = statuses.find(({ status }) => status.status === "refused");
	const failed = statuses.find(({ status }) => status.status === "failed");
	if (map.isError && map.data === undefined)
		overlay = (
			<ReadFailed
				error={map.error}
				onRetry={() => void map.refetch()}
				className="items-center"
			/>
		);
	else if (statuses.length === 0)
		overlay = (
			<p className="text-muted-foreground text-sm">
				{t`Pick a view for lines and links, buses, or both`}
			</p>
		);
	else if (!drawing && noResults.length === statuses.length)
		overlay = (
			<div className="flex flex-col items-center gap-2 text-center">
				<p className="font-medium text-sm">{t`No results to show`}</p>
				{solve ?? (
					<p className="text-muted-foreground text-sm">
						{t`Solve the latest version to see results`}
					</p>
				)}
			</div>
		);
	else if (!drawing && refused?.status.status === "refused")
		overlay = (
			<div className="flex max-w-96 flex-col items-center gap-2 text-center">
				<p className="font-medium text-sm">{t`Pick a shorter time window`}</p>
				{refused.status.detail && (
					<p className="text-muted-foreground text-sm">
						{refused.status.detail}
					</p>
				)}
				{datesShown && (
					<Button variant="outline" size="sm" onClick={pickDates}>
						{t`Pick dates…`}
					</Button>
				)}
			</div>
		);
	else if (!drawing && failed?.status.status === "failed")
		overlay = (
			<ReadFailed
				error={failed.status.error}
				onRetry={failed.status.retry}
				className="items-center"
			/>
		);
	const covered =
		overlay === null
			? undefined
			: noResults.length === statuses.length
				? "no-results"
				: refused
					? "refused"
					: "failed";
	for (const { value, status } of statuses) {
		const named = valueName(i18n, value);
		if (status.status === covered) continue;
		if (status.status === "no-results")
			reasons.push(
				solve
					? t`${named} needs results: solve this version to see it`
					: t`${named} needs results. Solve the latest version to see results`,
			);
		else if (status.status === "refused")
			reasons.push(
				status.detail
					? t`${named}: ${status.detail}`
					: t`${named} is too much to read`,
			);
		else if (status.status === "failed")
			reasons.push(t`${named} could not be read`);
	}

	const missing = drawnNetwork
		? (["line", "link"] as const).flatMap((type) => {
				let gone = 0;
				for (const [key, [bus0 = "", bus1 = ""]] of drawnNetwork.endsOf)
					if (
						key.startsWith(`${type} `) &&
						(!drawnNetwork.details.has(bus0) || !drawnNetwork.details.has(bus1))
					)
						gone += 1;
				return gone > 0
					? [
							type === "line"
								? t`${plural(gone, { one: "# line", other: "# lines" })} not shown: no coordinates`
								: t`${plural(gone, { one: "# link", other: "# links" })} not shown: no coordinates`,
						]
					: [];
			})
		: [];
	const ignored =
		conditions.length > 0
			? [
					...new Set(
						[branchData, busData].flatMap((data) => data?.ignored ?? []),
					),
				]
			: [];
	const filterText = conditions
		.map(({ key, operator, values }) => {
			const listed = values.map((value) => value ?? t`none`).join(", ");
			return operator === "in"
				? t`${key} is ${listed}`
				: t`${key} is not ${listed}`;
		})
		.join("; ");

	const trace = useMemo(
		() =>
			playing ? meanPerStep(playing.answers.filter((each) => each.starts)) : [],
		[playing],
	);
	const stamp = starts[shownStep];
	const stampLabel =
		stamp === undefined
			? ""
			: formatLabel(i18n, period[stamp] ?? "", {
					hour: !bucketed && (snapshotStep(period) ?? DAY) < DAY,
				});

	const tooltip = (hover: MapCardHover) => (
		<MapCardTooltip
			hover={hover}
			network={drawnNetwork}
			branches={branchData}
			buses={busData}
			busesType={card.buses?.component_type ?? null}
			step={shownStep}
			bucketed={bucketed}
			formatted={formatted}
			number={number}
			branchName={branchNoun}
		/>
	);

	if (!mapped || (counts.buses ?? 0) === 0)
		return (
			<MapCardFrame
				ref={cardRef}
				titleId={titleId}
				title={title}
				handle={handle}
				menu={menu}
				onEdit={onEdit}
			>
				<ChartCardState>
					{mapped
						? t`This network has no buses`
						: t`Maps are for PyPSA networks only`}
				</ChartCardState>
			</MapCardFrame>
		);

	const faded = overlay !== null && statuses.length > 0;
	const branchCount =
		(counts.lines ?? 0) + (counts.links ?? 0) + (counts.transformers ?? 0);
	const countsText = t`${plural(counts.buses ?? 0, { one: "# bus", other: "# buses" })} · ${plural(branchCount, { one: "# branch", other: "# branches" })}`;
	const countsLine = (
		<p className="absolute inset-0 flex items-center justify-center p-4 text-center text-foreground-secondary text-sm tabular-nums">
			{countsText}
		</p>
	);
	const mapArea = (
		<div className="relative min-h-40 flex-1 overflow-hidden border-y bg-muted">
			{near && drawnNetwork?.bounds && !noWebGL && (
				<MapChunkBoundary fallback={countsLine}>
					<Suspense fallback={null}>
						<div className={cn("absolute inset-0", faded && "opacity-40")}>
							<MapCardCanvas
								network={drawnNetwork as DrawnNetwork}
								results={results}
								view={view}
								locate={locate}
								tooltip={tooltip}
								onMerging={setMerging}
								onNoWebGL={() => setNoWebGL(true)}
								onView={onView}
								onBusClick={onBusClick}
								inspecting={panelUnits !== undefined}
								marker={
									!clicked || clicked.open
										? null
										: fanned
											? {
													at: clicked.at,
													centred: true,
													content: (
														<MapCardBusFan
															names={clicked.names}
															mapData={map.data}
															onPick={(bus) =>
																setClicked(
																	(held) => held && { ...held, chosen: bus },
																)
															}
															onClose={() => setClicked(null)}
														/>
													),
												}
											: {
													at: clicked.at,
													content: (
														<MapCardMeritPopup
															network={network}
															names={clicked.names}
															kind={clicked.kind}
															chosen={clicked.chosen}
															open={clicked.open}
															mapData={map.data}
															onPick={(bus) =>
																setClicked(
																	(held) => held && { ...held, chosen: bus },
																)
															}
															onBack={() =>
																setClicked(
																	(held) =>
																		held && {
																			...held,
																			chosen: null,
																			open: false,
																		},
																)
															}
															onOpen={() => {
																if (clicked.chosen !== null)
																	onShowMeritOrder?.(clicked.chosen);
																setClicked(
																	(held) => held && { ...held, open: true },
																);
															}}
															onClose={() => setClicked(null)}
														/>
													),
												}
								}
							/>
						</div>
					</Suspense>
				</MapChunkBoundary>
			)}
			{noWebGL && countsLine}
			{drawnNetwork && drawnNetwork.bounds === null && (
				<div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center text-sm">
					<p>
						{map.data !== undefined && hasCoordinates(map.data)
							? t`This network's coordinates are not longitude and latitude`
							: t`This network's buses have no coordinates`}
					</p>
					<p className="text-foreground-secondary tabular-nums">{countsText}</p>
				</div>
			)}
			{overlay && (
				<div
					role="status"
					className="absolute inset-0 z-20 flex items-center justify-center p-4"
				>
					<div className="rounded-lg bg-card/90 px-4 py-3 shadow-float">
						{overlay}
					</div>
				</div>
			)}
			{clicked && panelUnits && (
				<MapCardMeritPanel
					network={network}
					frame={shownFrame}
					units={panelUnits}
					others={clicked.names.length}
					onBack={() =>
						setClicked((held) => held && { ...held, chosen: null, open: false })
					}
					onClose={() => setClicked(null)}
				/>
			)}
			{drawing && (
				<MapCardLegend
					compact={compact}
					merging={merging}
					dark={dark}
					branches={branchData}
					buses={busData}
					busesValue={card.buses}
					bucketed={bucketed}
					formatted={formatted}
				/>
			)}
		</div>
	);
	return (
		<ChartStoreContext value={store}>
			<MapCardFrame
				ref={cardRef}
				titleId={titleId}
				title={title}
				handle={handle}
				menu={menu}
				onEdit={onEdit}
			>
				<div
					ref={pickerRef}
					className="flex shrink-0 justify-end px-4 pt-2 pb-2"
				>
					<ChartTimeWindow labels={period} />
				</div>
				{mapArea}
				<div className="flex shrink-0 flex-col gap-2 px-4 pt-2.5 pb-3">
					{playing && stepCount > 0 && !(docked && linked) && (
						<MapCardTimeline
							compact={compact}
							step={shownStep}
							steps={stepCount}
							running={running}
							trace={trace}
							stamp={stampLabel}
							onRun={toggle}
							onStep={goTo}
							speed={speed}
							onSpeed={setSpeed}
						/>
					)}
					{datesShown && (
						<div ref={setStrip}>
							<ChartOverviewStrip
								labels={period}
								silhouette={loaded.silhouette}
							/>
						</div>
					)}
					<div
						className={cn(
							"flex gap-x-4 gap-y-0.5 text-muted-foreground text-xs",
							compact ? "flex-col" : "items-start justify-between",
						)}
					>
						{caption && <span>{caption}</span>}
						{busiest && (
							<button
								type="button"
								title={t`Show on the map`}
								className="cursor-pointer whitespace-nowrap text-start tabular-nums underline-offset-4 hover:text-foreground hover:underline"
								onClick={() => busiest && locate.current?.(busiest.key)}
							>
								{busiest.text}
							</button>
						)}
					</div>
					{refused && drawing && datesShown && (
						<Button
							variant="outline"
							size="xs"
							className="self-start"
							onClick={pickDates}
						>
							{t`Pick dates…`}
						</Button>
					)}
					{[
						...reasons,
						...missing,
						...ignored.map((key) => t`Not filtered by ${key}`),
					].map((line) => (
						<span key={line} className="text-muted-foreground text-xs">
							{line}
						</span>
					))}
					{filterText && (
						<p className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
							<FunnelIcon aria-hidden className="size-3.5 shrink-0" />
							<span className="truncate" title={filterText}>
								{filterText}
							</span>
						</p>
					)}
				</div>
			</MapCardFrame>
		</ChartStoreContext>
	);
}

function MapCardFrame({
	ref,
	titleId,
	title,
	handle,
	menu,
	onEdit,
	children,
}: {
	ref: (node: HTMLElement | null) => void;
	titleId: string;
	title: string;
	handle?: ReactNode;
	menu?: ReactNode;
	onEdit?: (search?: CardSearch) => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<section
			ref={ref}
			data-slot="map-card"
			aria-labelledby={titleId}
			className="@container flex h-full min-w-0 flex-col overflow-hidden rounded-lg border bg-card"
		>
			<header className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5 text-sm">
				{handle}
				<MapIcon
					aria-hidden
					className="size-3.5 shrink-0 text-muted-foreground"
				/>
				<h2 id={titleId} className="min-w-0 truncate font-medium">
					{title}
				</h2>
				<div className="ms-auto flex shrink-0 items-center gap-1">
					{onEdit && (
						<>
							<Button variant="ghost" size="sm" onClick={() => onEdit()}>
								<SlidersHorizontal />
								<span className={HEADER_LABEL}>{t`Customise`}</span>
							</Button>
							<Tooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={t`Full view`}
											onClick={() => onEdit({ panel: "hidden" })}
										/>
									}
								>
									<Maximize2Icon />
								</TooltipTrigger>
								<TooltipContent>{t`Full view`}</TooltipContent>
							</Tooltip>
						</>
					)}
					{menu}
				</div>
			</header>
			{children}
		</section>
	);
}

function MapCardLegend({
	compact,
	merging,
	dark,
	branches,
	buses,
	busesValue,
	bucketed,
	formatted,
}: {
	compact: boolean;
	merging: boolean;
	dark: boolean;
	branches: LayerData | null | undefined;
	buses: LayerData | null | undefined;
	busesValue: MapCardModel["buses"];
	bucketed: boolean;
	formatted: (data: LayerData, key: string, value: number) => string;
}) {
	const { t, i18n } = useLingui();
	const block = (
		data: LayerData,
		layer: "branches" | "buses",
		value: string,
		key: string,
	) => {
		const { scale } = data;
		const shown =
			data.plays && bucketed ? t`Mean ${meanName(data.value, value)}` : value;
		const named =
			layer === "branches"
				? t`Lines and links · ${shown}`
				: t`Buses · ${shown}`;
		const same = scale !== null && scale.low === scale.high && !data.loading;
		const zero =
			scale !== null &&
			!data.loading &&
			scale.low < 0 &&
			scale.high > 0 &&
			scaled(scale, 0);
		const net = "view" in data.value && data.value.view === "net-import-export";
		const capacity =
			"view" in data.value && data.value.view === "capacity-added";
		return (
			<div key={layer} className="flex flex-col gap-1">
				{!compact && <span className="font-medium">{named}</span>}
				{zero !== false && !compact && (
					<div className="relative h-3.5">
						<span
							className="absolute -translate-x-1/2"
							style={{ left: `${zero * 100}%` }}
						>
							{i18n.number(0)}
						</span>
					</div>
				)}
				<div className="relative">
					<div
						aria-hidden
						className="h-2 rounded-full"
						style={{
							background: same ? rampColour(dark, 0) : rampGradient(dark),
						}}
					/>
					{zero !== false && (
						<div
							aria-hidden
							className="absolute -top-0.75 h-3.5 w-0.5 rounded-full bg-foreground"
							style={{ left: `${zero * 100}%` }}
						/>
					)}
				</div>
				{scale !== null &&
					!compact &&
					(same ? (
						<span className="text-muted-foreground">
							{capacity && scale.low === 0
								? t`All ${formatted(data, key, 0)}: the solve added no capacity`
								: t`All ${formatted(data, key, scale.low)}`}
						</span>
					) : (
						<div className="flex justify-between gap-2 text-muted-foreground tabular-nums">
							<span>{formatted(data, key, scale.low)}</span>
							<span>{formatted(data, key, scale.high)}</span>
						</div>
					))}
				{net && zero !== false && !compact && (
					<span className="text-foreground-secondary">
						{t`Below 0 a bus imports; above 0 it exports`}
					</span>
				)}
			</div>
		);
	};
	const flow =
		branches &&
		"view" in branches.value &&
		branches.value.view === "power-flow";
	return (
		<div
			className={cn(
				"absolute start-3 bottom-3 z-10 flex flex-col gap-2 rounded-lg bg-card px-3 py-2.5 text-xs shadow-float",
				compact ? "w-36" : "w-52",
			)}
		>
			{branches &&
				block(
					branches,
					"branches",
					valueName(i18n, branches.value),
					unitKey(branches),
				)}
			{buses &&
				busesValue &&
				block(buses, "buses", busValueName(i18n, busesValue, true), "")}
			{!compact && flow && (
				<>
					<span className="text-foreground-secondary">{t`Width shows flow in MW`}</span>
					<span className="text-foreground-secondary">{t`Arrow shows direction`}</span>
					<span className="text-foreground-secondary">{t`Dashed is a link`}</span>
				</>
			)}
			{!compact && merging && branches && branches.merge === "highest" && (
				<span className="text-foreground-secondary">
					{t`A merged line shows its busiest line or link`}
				</span>
			)}
		</div>
	);
}

export function MapCardTimeline({
	compact,
	step,
	steps,
	running,
	trace,
	stamp,
	onRun,
	onStep,
	speed,
	onSpeed,
}: {
	compact: boolean;
	step: number;
	steps: number;
	running: boolean;
	trace: readonly number[];
	stamp: string;
	onRun: () => void;
	onStep: (step: number) => void;
	speed: number;
	onSpeed: (speed: number) => void;
}) {
	const { t, i18n } = useLingui();
	const speedName = (value: number) =>
		`${i18n.number(value, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}x`;
	const path = useMemo(() => {
		if (trace.length === 0) return "";
		let high = 0;
		let low = 0;
		for (const value of trace) {
			high = Math.max(high, value);
			low = Math.min(low, value);
		}
		const range = high - low || 1;
		const y = (value: number) => 28 - ((value - low) / range) * 26;
		return trace
			.map((value, at) => `${at === 0 ? "M" : "L"}${at},${y(value)}`)
			.join("");
	}, [trace]);
	return (
		<div className="flex h-8 items-center gap-3">
			<div className="flex shrink-0 items-center gap-1">
				<Button
					variant="outline"
					size="icon"
					aria-label={running ? t`Pause` : t`Play`}
					disabled={steps < 2}
					onClick={onRun}
				>
					{running ? <PauseIcon /> : <PlayIcon />}
				</Button>
				{!compact && (
					<>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t`Previous step`}
							disabled={step === 0}
							onClick={() => onStep(step - 1)}
						>
							<ChevronLeftIcon />
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t`Next step`}
							disabled={step >= steps - 1}
							onClick={() => onStep(step + 1)}
						>
							<ChevronRightIcon />
						</Button>
					</>
				)}
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="sm"
								className="min-w-14 tabular-nums"
								aria-label={t`Playback speed, ${speedName(speed)}`}
							/>
						}
					>
						{speedName(speed)}
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						<DropdownMenuRadioGroup
							value={String(speed)}
							onValueChange={(value) => onSpeed(Number(value))}
						>
							{SPEEDS.map((value) => (
								<DropdownMenuRadioItem
									key={value}
									value={String(value)}
									className="tabular-nums"
								>
									{speedName(value)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<div
				className={cn(
					"relative h-8 min-w-0 flex-1 rounded-md has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
					// With no outline to draw, the track still shows where it runs.
					trace.length === 0 && "bg-muted",
				)}
			>
				<svg
					aria-hidden
					viewBox={`0 0 ${Math.max(1, trace.length - 1)} 30`}
					preserveAspectRatio="none"
					className="absolute inset-x-0 top-0.5 h-7 w-full overflow-visible"
				>
					<path
						d={path && `${path}L${trace.length - 1},30L0,30Z`}
						className="fill-brand/12"
					/>
					<path
						d={path}
						fill="none"
						className="stroke-brand"
						strokeWidth={1.25}
						vectorEffect="non-scaling-stroke"
					/>
				</svg>
				<div
					aria-hidden
					className="absolute inset-y-0 -ms-px w-0.5 bg-brand"
					style={{ left: `${steps > 1 ? (step / (steps - 1)) * 100 : 0}%` }}
				/>
				<input
					type="range"
					min={0}
					max={Math.max(0, steps - 1)}
					step={1}
					value={step}
					aria-label={t`Time shown on the map`}
					aria-valuetext={stamp}
					onChange={(event) => onStep(Number(event.target.value))}
					className="absolute inset-0 size-full cursor-pointer opacity-0"
				/>
			</div>
			<span className="flex h-7 shrink-0 items-center rounded-md border px-2.5 font-medium text-sm tabular-nums">
				{stamp}
			</span>
		</div>
	);
}

function MapCardTooltip({
	hover,
	network,
	branches,
	buses,
	busesType,
	step,
	bucketed,
	formatted,
	number,
	branchName,
}: {
	hover: MapCardHover;
	network: DrawnNetwork | null;
	branches: LayerData | null | undefined;
	buses: LayerData | null | undefined;
	busesType: string | null;
	step: number;
	bucketed: boolean;
	formatted: (data: LayerData, key: string, value: number) => string;
	number: (value: number, digits?: number) => string;
	branchName: (key: string) => string;
}) {
	const { t, i18n } = useLingui();
	const { layer, properties } = hover;
	const name = String(properties.name ?? "");
	const rows: [string, string][] = [];
	let heading = name;
	let note: string | undefined;
	const mean = (label: string, data: LayerData) =>
		data.plays && bucketed ? t`Mean ${meanName(data.value, label)}` : label;
	const flowView =
		branches &&
		"view" in branches.value &&
		branches.value.view === "power-flow";
	const valueLabel = (data: LayerData) =>
		mean(
			data.loading && flowView ? t`Loading` : valueName(i18n, data.value),
			data,
		);
	if (layer === "branch-hits" || layer === "link-hits") {
		const type =
			layer === "link-hits" ? "link" : String(properties.type ?? "line");
		const key = `${type} ${name}`;
		heading =
			type === "link"
				? t`Link ${name}`
				: type === "line"
					? t`Line ${name}`
					: t`Transformer ${name}`;
		if (branches && type !== "transformer" && !properties.secondary) {
			const value = at(branches.values.get(key), step);
			const rating = branches.ratings.get(key);
			const flow = at(branches.flows?.get(key), step);
			const ends = network?.endsOf.get(key) ?? [];
			const limit =
				type === "link" && flow != null && flow < 0
					? at(branches.backward.get(key), step)
					: at(branches.limits.get(key), step);
			const limitText = (amount: number) =>
				type === "line"
					? t`${number(amount, 0)} MVA`
					: t`${number(amount, 0)} MW`;
			if (rating === 0) {
				rows.push(
					[valueLabel(branches), t`No capacity`],
					[t`Limit`, limitText(0)],
				);
				note = t`The solve gave it no capacity, so it carries nothing and has no loading.`;
			} else if (value != null) {
				rows.push([valueLabel(branches), formatted(branches, key, value)]);
			} else if (flowView && rating != null && rating > 0 && limit == null) {
				rows.push([valueLabel(branches), t`No usable capacity at this step`]);
			}
			if (flowView && flow != null && rating !== 0) {
				rows.push([
					bucketed ? t`Mean net flow` : t`Flow`,
					t`${number(Math.abs(flow), 0)} MW`,
				]);
				const [from = "", to = ""] = flow >= 0 ? ends : [ends[1], ends[0]];
				if (flow !== 0) rows.push([t`Direction`, `${from} → ${to}`]);
				if (limit != null) rows.push([t`Limit`, limitText(Math.abs(limit))]);
				const length = network?.branchOf.get(key)?.length;
				if (length != null) rows.push([t`Length`, t`${number(length, 0)} km`]);
			}
		}
	} else if (layer === "merged-hits" && branches) {
		const { members } = hover;
		const lines = members.filter(({ key }) => key.startsWith("line ")).length;
		const links = members.length - lines;
		heading = [
			lines > 0 && t`${plural(lines, { one: "# line", other: "# lines" })}`,
			links > 0 && t`${plural(links, { one: "# link", other: "# links" })}`,
		]
			.filter(Boolean)
			.join(" · ");
		const held = members.flatMap(({ key, forward }) => {
			const value = at(branches.values.get(key), step);
			const flow = at(branches.flows?.get(key), step);
			return value == null ? [] : [{ key, value, flow, forward }];
		});
		const totalOf = (type: string) =>
			held
				.filter(({ key }) => key.startsWith(type))
				.reduce((sum, { value }) => sum + value, 0);
		const capacity =
			"view" in branches.value && branches.value.view === "capacity-added";
		if (held.length > 0 && capacity) {
			if (held.some(({ key }) => key.startsWith("line ")))
				rows.push([t`Lines`, formatted(branches, "line ", totalOf("line "))]);
			if (held.some(({ key }) => key.startsWith("link ")))
				rows.push([t`Links`, formatted(branches, "link ", totalOf("link "))]);
		} else if (held.length > 0 && branches.merge === "total") {
			rows.push([t`Total`, formatted(branches, "line ", totalOf(""))]);
		} else {
			const top = highest(
				held.map(({ key }) => key),
				branches.values,
				step,
			);
			if (top)
				rows.push([
					t`Busiest`,
					t`${branchName(top[0])} at ${formatted(branches, top[0], top[1])}`,
				]);
		}
		if (flowView && held.length > 0) {
			const total = held.reduce(
				(sum, { flow }) => sum + Math.abs(flow ?? 0),
				0,
			);
			rows.push([t`Total flow`, t`${number(total, 0)} MW`]);
			const ways = new Set(
				held.flatMap(({ flow, forward }) =>
					flow ? [Math.sign(flow) * (forward ? 1 : -1)] : [],
				),
			);
			if (ways.size > 0)
				rows.push([t`Direction`, ways.size === 1 ? t`One way` : t`Both ways`]);
		}
		note = t`Zoom in to see each line.`;
	} else if (
		(layer === "buses" || layer === "bus-dots" || layer === "bubbles") &&
		buses
	) {
		// A spot or bubble holding several buses shows the one whose value colours it.
		const top = highest(hover.names, buses.values, step);
		const token = TYPE_TOKENS[busesType ?? ""];
		if (layer === "bubbles") {
			heading = t`${plural(hover.names.length, { one: "# bus", other: "# buses" })}`;
			if (top)
				rows.push([
					t`Highest`,
					t`${top[0]} at ${formatted(buses, top[0], top[1])}`,
				]);
			note = t`Zoom in to see each bus.`;
		} else if (top) {
			heading = top[0];
			rows.push([valueLabel(buses), formatted(buses, top[0], top[1])]);
			if (token && network) {
				const count = network.ports[token].filter(({ buses: held }) =>
					held.includes(heading),
				).length;
				rows.push([typeLabel(token), i18n.number(count)]);
			}
		}
	}
	const drawsIt =
		layer === "branch-hits" || layer === "link-hits" || layer === "merged-hits"
			? branches
			: buses;
	if (!drawsIt) return null;
	// The tooltip opens away from the nearer edges, so it never leaves the map.
	const right = hover.x > hover.width / 2;
	const below = hover.y < hover.height / 2;
	return (
		<div
			role="tooltip"
			className="pointer-events-none absolute z-30 w-max max-w-60 rounded-lg border bg-popover px-3.5 py-3 text-xs shadow-float"
			style={{
				...(right
					? { right: hover.width - hover.x + TOOLTIP_GAP_PX }
					: { left: hover.x + TOOLTIP_GAP_PX }),
				...(below
					? { top: hover.y + TOOLTIP_GAP_PX }
					: { bottom: hover.height - hover.y + TOOLTIP_GAP_PX }),
			}}
		>
			<div className="font-medium">{heading}</div>
			{rows.length > 0 && (
				<div className="mt-2 flex flex-col gap-1">
					{rows.map(([label, value]) => (
						<div key={label} className="flex justify-between gap-4">
							<span className="text-muted-foreground">{label}</span>
							<span className="text-end tabular-nums">{value}</span>
						</div>
					))}
				</div>
			)}
			{note && <p className="mt-2 text-muted-foreground">{note}</p>}
		</div>
	);
}

const TYPE_TOKENS: Record<
	string,
	"generators" | "loads" | "storage_units" | "stores"
> = {
	Generator: "generators",
	Load: "loads",
	StorageUnit: "storage_units",
	Store: "stores",
};

// Buses at one place fan out in a ring up to this many; more are listed in a panel.
const FAN_MOST = 12;

function MapCardBusFan({
	names,
	mapData,
	onPick,
	onClose,
}: {
	names: readonly string[];
	mapData: MapData | undefined;
	onPick: (bus: string) => void;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const radius = Math.max(56, names.length * 11);
	return (
		<div
			role="dialog"
			aria-label={t`${plural(names.length, { one: "# bus here", other: "# buses here" })}`}
			className="relative size-0"
		>
			<svg
				aria-hidden
				className="pointer-events-none absolute overflow-visible"
				width={0}
				height={0}
			>
				{names.map((bus, index) => {
					const angle = (index / names.length) * 2 * Math.PI - Math.PI / 2;
					return (
						<line
							key={bus}
							x1={0}
							y1={0}
							x2={Math.cos(angle) * radius}
							y2={Math.sin(angle) * radius}
							className="stroke-foreground/40"
						/>
					);
				})}
			</svg>
			<Button
				variant="outline"
				size="icon-xs"
				className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full shadow-float"
				aria-label={t`Close`}
				onClick={onClose}
			>
				<XIcon />
			</Button>
			{names.map((bus, index) => {
				const angle = (index / names.length) * 2 * Math.PI - Math.PI / 2;
				const x = Math.cos(angle) * radius;
				const y = Math.sin(angle) * radius;
				const units = mapData ? unitsAt(mapData, bus) : undefined;
				const left = x < -1;
				return (
					<button
						key={bus}
						type="button"
						title={units ? bus : t`${bus}: no generators`}
						onClick={() => onPick(bus)}
						className={cn(
							"absolute flex -translate-y-1/2 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
							left && "-translate-x-full flex-row-reverse",
							!units && "opacity-50",
						)}
						style={{ left: x + (left ? 5 : -5), top: y }}
					>
						<span
							aria-hidden
							className="size-2.5 shrink-0 rounded-full border-2 border-foreground bg-card"
						/>
						<span className="max-w-36 truncate rounded-sm bg-popover/95 px-1 text-popover-foreground text-xs shadow-float hover:bg-accent">
							{bus}
						</span>
					</button>
				);
			})}
		</div>
	);
}

function MapCardMeritPanel({
	network,
	frame,
	units,
	others,
	onBack,
	onClose,
}: {
	network: Network;
	frame: LinkedMapFrame;
	units: BusUnits;
	/** How many buses share the dot it was picked from. */
	others: number;
	onBack: () => void;
	onClose: () => void;
}) {
	const { t } = useLingui();
	return (
		<section
			aria-label={t`Merit order at ${units.bus}`}
			className="absolute end-3 top-3 z-20 flex w-96 flex-col gap-2 rounded-xl border bg-popover p-3 text-popover-foreground text-xs shadow-float @max-md:start-3 @max-md:w-auto"
		>
			<div className="flex items-center gap-2">
				{others > 1 && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t`Back to the ${others} buses here`}
						title={t`Back to the ${others} buses here`}
						onClick={onBack}
					>
						<ArrowLeftIcon />
					</Button>
				)}
				<div className="min-w-0">
					<p className="text-muted-foreground">{t`Merit order`}</p>
					<p className="truncate font-medium text-sm" title={units.bus}>
						{units.bus}
					</p>
				</div>
				<Button
					variant="ghost"
					size="icon-xs"
					className="ms-auto"
					aria-label={t`Close`}
					onClick={onClose}
				>
					<XIcon />
				</Button>
			</div>
			<MapCardMeritChart network={network} frame={frame} units={units} />
		</section>
	);
}

function MapCardMeritPopup({
	network,
	names,
	kind,
	chosen,
	open,
	mapData,
	onPick,
	onBack,
	onOpen,
	onClose,
}: {
	network: Network;
	names: readonly string[];
	kind: "spot" | "cluster";
	chosen: string | null;
	open: boolean;
	mapData: MapData | undefined;
	onPick: (bus: string) => void;
	onBack: () => void;
	onOpen: () => void;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const units = chosen && mapData ? unitsAt(mapData, chosen) : undefined;
	const solved = network.results_run_id != null;
	const several = t`${plural(names.length, { one: "# bus here", other: "# buses here" })}`;
	let body: ReactNode;
	if (kind === "cluster")
		body = (
			<p className="text-muted-foreground">
				{t`These buses are at different places: zoom in to one bus to see its merit order`}
			</p>
		);
	else if (chosen === null)
		body = (
			<ul className="flex max-h-64 flex-col overflow-y-auto">
				{names.map((bus) => {
					const owned = mapData ? unitsAt(mapData, bus) : undefined;
					return (
						<li key={bus}>
							<button
								type="button"
								onClick={() => onPick(bus)}
								className={cn(
									"flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-start hover:bg-accent",
									!owned && "text-muted-foreground",
								)}
							>
								<span
									aria-hidden
									className="size-2.5 shrink-0 rounded-full border-2 border-current"
								/>
								<span className="min-w-0 truncate">{bus}</span>
								{!owned && (
									<span className="ms-auto shrink-0">{t`no generators`}</span>
								)}
							</button>
						</li>
					);
				})}
			</ul>
		);
	else if (!units)
		body = (
			<p className="text-muted-foreground">{t`This bus has no generators`}</p>
		);
	else if (!solved)
		body = (
			<p className="text-muted-foreground">
				{t`Solve the latest version to see the merit order`}
			</p>
		);
	else if (!open)
		body = (
			<Button size="xs" className="self-start" onClick={onOpen}>
				{t`Show merit order`}
			</Button>
		);
	else body = null;
	return (
		<div className="flex w-64 flex-col gap-2 rounded-lg border bg-popover p-3 text-popover-foreground text-xs shadow-float">
			{kind === "spot" && names.length > 1 && chosen !== null && (
				<Button
					variant="ghost"
					size="xs"
					className="self-start"
					onClick={onBack}
				>
					<ArrowLeftIcon />
					{several}
				</Button>
			)}
			<div className="flex items-center gap-2">
				<p
					className="min-w-0 truncate font-medium text-sm"
					title={chosen ?? undefined}
				>
					{chosen ?? several}
				</p>
				<Button
					variant="ghost"
					size="icon-xs"
					className="ms-auto"
					aria-label={t`Close`}
					onClick={onClose}
				>
					<XIcon />
				</Button>
			</div>
			{body}
		</div>
	);
}

function MapCardMeritChart({
	network,
	frame,
	units,
}: {
	network: Network;
	frame: LinkedMapFrame;
	units: BusUnits;
}) {
	const { t } = useLingui();
	const picked = useMemo(() => [units], [units]);
	const { failed, loading, scales, facets, colourOf, costUnit, when } =
		useMeritOrder(network, frame, picked);
	const [facet] = facets;
	if (failed)
		return (
			<p className="text-muted-foreground">{t`The merit order could not be read`}</p>
		);
	if (loading || !scales || !facet)
		return <p className="text-muted-foreground">{t`Loading…`}</p>;
	return (
		<div className="flex flex-col gap-1">
			<MeritFacet
				facet={facet}
				top={scales.top}
				bottom={scales.bottom}
				width={scales.widths.get(facet.bus) ?? 1}
				colourOf={colourOf}
				costUnit={costUnit}
				caption={false}
			/>
			<p className="text-muted-foreground tabular-nums">{when}</p>
		</div>
	);
}
