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
import type { MapCardHover } from "@/features/map/map-card-canvas";
import { MapChunkBoundary } from "@/features/map/map-chunk-boundary";
import { networkMapQueryOptions } from "@/features/map/map-reads";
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
	type Answered,
	busValueName,
	layerReads,
	MAP_VIEWS,
	type MapRead,
	mapTitle,
	meanPerStep,
	rampColour,
	rampGradient,
	type Scale,
	scaled,
	scaleOf,
	valueName,
	viewReadsResults,
} from "@/features/visualisation/map-views";
import type {
	BranchView,
	BusView,
	MapCard as MapCardModel,
	MapValue,
} from "@/features/visualisation/model";
import {
	type LayerStatus,
	useMapReads,
} from "@/features/visualisation/use-map-reads";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	readsResults,
	shapeOf,
	typesRead,
} from "@/features/visualisation/utils";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	FunnelIcon,
	MapIcon,
	Maximize2Icon,
	PauseIcon,
	PlayIcon,
	SlidersHorizontal,
} from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const MapCardCanvas = lazy(() =>
	import("@/features/map/map-card-canvas").then(({ MapCardCanvas }) => ({
		default: MapCardCanvas,
	})),
);

const STEP_MS = 250;
// A legend over lines and links together, which Capacity added gives in both units.
const BOTH = "both";
const unitKey = ({ values }: { values: Map<string, unknown> }) => {
	const keys = [...values.keys()];
	const lines = keys.some((key) => key.startsWith("line "));
	const links = keys.some((key) => key.startsWith("link "));
	return lines && links ? BOTH : lines ? "line " : "link ";
};
// How many colours a bus can take, each drawn once as an image.
const BUS_COLOURS = 64;

// A view's name reads in lower case after "Mean"; a name its author gave keeps its case.
const meanOf = (
	t: ReturnType<typeof useLingui>["t"],
	value: MapValue<BranchView | BusView>,
	name: string,
) => t`Mean ${"view" in value ? name.toLocaleLowerCase() : name}`;
const HOUR = 3_600_000;
const COMPACT_COLS = 8;

type Layer = "branches" | "buses";

/** A layer's answers by the key the map draws it under, one value per step. */
interface LayerData {
	layer: Layer;
	value: MapValue<BranchView | BusView>;
	plays: boolean;
	starts: number[] | null;
	values: Map<string, (number | null)[]>;
	flows: Map<string, (number | null)[]> | null;
	limits: Map<string, (number | null)[]>;
	backward: Map<string, (number | null)[]>;
	ratings: Map<string, number | null>;
	scale: Scale | null;
	loading: boolean;
	merge: "total" | "highest";
	unit: (key: string) => string | null;
	ignored: string[];
	largestFlow: number;
	answers: Answered[];
}

const keyOf = (read: MapRead, name: string) =>
	read.type === "Line"
		? `line ${name}`
		: read.type === "Link"
			? `link ${name}`
			: name;

const at = (series: readonly (number | null)[] | undefined, step: number) =>
	series === undefined
		? undefined
		: series.length === 1
			? series[0]
			: series[step];

function layerData(
	layer: Layer,
	value: MapValue<BranchView | BusView>,
	status: LayerStatus,
	unitOf: (answered: string | null) => string | null,
): LayerData | undefined {
	if (status.status !== "ready") return undefined;
	const by = (role: MapRead["role"]) => {
		const held = new Map<string, (number | null)[]>();
		for (const { read, answer } of status.reads)
			if (read.role === role)
				for (const [name, series] of answer.values)
					held.set(keyOf(read, name), series);
		return held;
	};
	const values = by("value");
	const flows = by("flow");
	const view = "view" in value ? MAP_VIEWS[value.view] : undefined;
	const loading = view?.loading ?? false;
	const answers = status.reads.flatMap(({ read, answer }) =>
		read.role === "value" ? [answer] : [],
	);
	const starts =
		status.reads.find(({ answer }) => answer.starts !== null)?.answer.starts ??
		null;
	let largestFlow = 0;
	for (const series of flows.values())
		for (const flow of series)
			if (flow !== null) largestFlow = Math.max(largestFlow, Math.abs(flow));
	const answeredUnit = answers.find(({ unit }) => unit !== null)?.unit ?? null;
	const capacity = "view" in value && value.view === "capacity-added";
	return {
		layer,
		value,
		plays: status.plays,
		starts,
		values,
		flows: "view" in value && value.view === "power-flow" ? flows : null,
		limits: by("limit"),
		backward: by("backward"),
		ratings: new Map(
			[...by("rating")].map(([key, series]) => [key, series[0] ?? null]),
		),
		scale: scaleOf(loading, values.values()),
		loading,
		merge: view?.merge ?? "highest",
		unit: (key) =>
			capacity
				? key === BOTH
					? "MVA / MW"
					: key.startsWith("line ")
						? "MVA"
						: "MW"
				: (view?.unit ?? unitOf(answeredUnit)),
		ignored: [...new Set(status.reads.flatMap(({ answer }) => answer.ignored))],
		largestFlow,
		answers,
	};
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
}

export function MapCard({
	network,
	card,
	catalogue,
	handle,
	menu,
	onEdit,
	solve,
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
	const [asked, setAsked] = useState(shownWindow);
	useEffect(() => {
		const pause = setTimeout(() => setAsked(shownWindow), ZOOM_PAUSE);
		return () => clearTimeout(pause);
	}, [shownWindow]);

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
	const reads = (layer: Layer, value: MapValue<BranchView | BusView> | null) =>
		value === null
			? null
			: {
					reads: layerReads(layer, value, card.buses, varies, typeOf),
					results:
						"view" in value
							? viewReadsResults(value.view)
							: readsResults(value.formula.expression, catalogue.descriptions),
				};
	const layers = {
		branches: reads("branches", card.branches),
		buses: reads("buses", card.buses?.value ?? null),
	};
	const typeToken = (type: string) =>
		catalogue.framework.find(({ component_type }) => component_type === type)
			?.url_token ?? "";
	// Counted unfiltered from the map's own data, so reads wait for it.
	const mapCounts = drawnNetwork?.counts as Record<string, number> | undefined;
	const series = (read: MapRead) =>
		mapCounts?.[read.by === "bus" ? "buses" : typeToken(read.type)] ?? 0;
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

	// A new window keeps the last frame of every layer until each answer lands, so one
	// timestamp never labels two windows; a new value is never drawn with the old one's.
	const last = useRef<
		Partial<Record<Layer, { key: string; status: LayerStatus }>>
	>({});
	const readsKey = (layer: Layer) =>
		JSON.stringify(layers[layer]?.reads ?? null);
	const heldFor = (layer: Layer) => {
		const held = last.current[layer];
		return held?.key === readsKey(layer) && held.status.status === "ready"
			? held.status
			: undefined;
	};
	const holding = (["branches", "buses"] as const).some(
		(layer) =>
			loaded[layer].status === "loading" && heldFor(layer) !== undefined,
	);
	const settled = (layer: Layer): LayerStatus => {
		const held = heldFor(layer);
		if (holding && held) return held;
		if (!holding)
			last.current[layer] = { key: readsKey(layer), status: loaded[layer] };
		return loaded[layer];
	};
	const branchStatus = settled("branches");
	const busStatus = settled("buses");
	const marginalUnit =
		catalogue.descriptions
			.find(({ component_type }) => component_type === "Bus")
			?.fields.find(({ name }) => name === "marginal_price")?.unit ?? null;
	const formulaUnit = (value: MapValue<BranchView | BusView> | null) =>
		value && "formula" in value ? value.formula.unit : null;
	// Worked out again only when an answer or the value changes, not on each step.
	const drawn = useRef(
		new Map<Layer, { answers: unknown[]; key: string; data?: LayerData }>(),
	);
	const dataOf = (
		layer: Layer,
		value: MapValue<BranchView | BusView>,
		status: LayerStatus,
		unitOf: (answered: string | null) => string | null,
	) => {
		const answers =
			status.status === "ready" ? status.reads.map(({ answer }) => answer) : [];
		const key = JSON.stringify([status.status, value, unitOf(null)]);
		const held = drawn.current.get(layer);
		if (
			held?.key === key &&
			held.answers.length === answers.length &&
			held.answers.every((answer, at) => answer === answers[at])
		)
			return held.data;
		const data = layerData(layer, value, status, unitOf);
		drawn.current.set(layer, { answers, key, data });
		return data;
	};
	const branchData =
		card.branches &&
		dataOf(
			"branches",
			card.branches,
			branchStatus,
			(answered) => formulaUnit(card.branches) ?? answered,
		);
	const busValue = card.buses?.value ?? null;
	const busData =
		busValue &&
		dataOf("buses", busValue, busStatus, (answered) =>
			"view" in busValue && busValue.view === "average-price"
				? marginalUnit
				: (formulaUnit(busValue) ?? answered),
		);
	const playing = [branchData, busData].find((data) => data?.plays);
	const playingNow = playing !== undefined;
	const starts = playing?.starts ?? [];
	const stepCount = starts.length;

	const [step, setStep] = useState(0);
	const [running, setRunning] = useState(false);
	// A new window pauses at once, and goes back to its first step once its frame shows.
	const windowKey = JSON.stringify(asked);
	const [askedKey, setAskedKey] = useState(windowKey);
	if (askedKey !== windowKey) {
		setAskedKey(windowKey);
		setRunning(false);
	}
	const framed = useRef({
		window: asked,
		key: windowKey,
		resolution: loaded.resolution,
		bucketed: loaded.bucketed,
		silhouette: loaded.silhouette,
	});
	if (!holding)
		framed.current = {
			window: asked,
			key: windowKey,
			resolution: loaded.resolution,
			bucketed: loaded.bucketed,
			silhouette:
				loaded.silhouette.length > 0 || !playingNow
					? loaded.silhouette
					: framed.current.silhouette,
		};
	const [stepKey, setStepKey] = useState(framed.current.key);
	if (stepKey !== framed.current.key) {
		setStepKey(framed.current.key);
		setStep(0);
	}
	const shownStep = Math.min(step, Math.max(0, stepCount - 1));
	const [hidden, setHidden] = useState(
		() => typeof document !== "undefined" && document.hidden,
	);
	useEffect(() => {
		const changed = () => setHidden(document.hidden);
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	const advancing = running && seen && !hidden && stepCount > 1;
	useEffect(() => {
		if (!advancing) return;
		const timer = setInterval(
			() =>
				setStep((held) => {
					const next = Math.min(held + 1, stepCount - 1);
					if (next === stepCount - 1) setRunning(false);
					return next;
				}),
			STEP_MS,
		);
		return () => clearInterval(timer);
	}, [advancing, stepCount]);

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
		// Each bus colour draws an image of its own, so buses take one of a few colours.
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

	const { resolution } = framed.current;
	const bucketed = playing !== undefined && framed.current.bucketed;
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
		? t`Loading against each branch’s limit: s_nom_opt × s_max_pu for a line, p_nom_opt × p_max_pu for a link`
		: [branchData, busData]
				.flatMap((data) => (data ? [valueName(i18n, data.value)] : []))
				.join(" · ");
	const windowText = formatWindow(i18n, period, framed.current.window);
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
	if (loadingView && branchData?.plays && results?.branches) {
		let top: [string, number] | undefined;
		for (const entry of results.branches.values)
			if (top === undefined || entry[1] > top[1]) top = entry;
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
	const view = useRef<LngLatBoundsLike | null>(null);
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
	if (statuses.length === 0)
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

	if (!mapped)
		return (
			<MapCardFrame
				ref={cardRef}
				titleId={titleId}
				title={title}
				handle={handle}
				menu={menu}
				onEdit={onEdit}
			>
				<ChartCardState>{t`Maps are for PyPSA networks only`}</ChartCardState>
			</MapCardFrame>
		);

	const faded = overlay !== null && statuses.length > 0;
	const branchCount =
		(counts.lines ?? 0) + (counts.links ?? 0) + (counts.transformers ?? 0);
	const countsLine = (
		<p className="absolute inset-0 flex items-center justify-center p-4 text-center text-foreground-secondary text-sm tabular-nums">
			{t`${plural(counts.buses ?? 0, { one: "# bus", other: "# buses" })} · ${plural(branchCount, { one: "# branch", other: "# branches" })}`}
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
							/>
						</div>
					</Suspense>
				</MapChunkBoundary>
			)}
			{(noWebGL || map.error !== null) && countsLine}
			{drawnNetwork && drawnNetwork.bounds === null && (
				<div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center text-sm">
					<p>
						{map.data !== undefined && hasCoordinates(map.data)
							? t`This network's coordinates are not longitude and latitude`
							: t`This network's buses have no coordinates`}
					</p>
					{countsLine}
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
					{playing && stepCount > 0 && (
						<MapCardTimeline
							compact={compact}
							step={shownStep}
							steps={stepCount}
							running={running}
							trace={trace}
							stamp={stampLabel}
							onRun={() => {
								if (!running && shownStep >= stepCount - 1) setStep(0);
								setRunning(!running);
							}}
							onStep={(next) => {
								setRunning(false);
								setStep(Math.max(0, Math.min(stepCount - 1, next)));
							}}
						/>
					)}
					{datesShown && (
						<div ref={setStrip}>
							<ChartOverviewStrip
								labels={period}
								silhouette={framed.current.silhouette}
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
		const shown = data.plays && bucketed ? meanOf(t, data.value, value) : value;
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
								? t`All ${i18n.number(0)} MVA: the solve added no capacity`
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

function MapCardTimeline({
	compact,
	step,
	steps,
	running,
	trace,
	stamp,
	onRun,
	onStep,
}: {
	compact: boolean;
	step: number;
	steps: number;
	running: boolean;
	trace: readonly number[];
	stamp: string;
	onRun: () => void;
	onStep: (step: number) => void;
}) {
	const { t } = useLingui();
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
			</div>
			<div className="relative h-8 min-w-0 flex-1">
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
		data.plays && bucketed ? meanOf(t, data.value, label) : label;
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
		if (branches && type !== "transformer") {
			const value = at(branches.values.get(key), step);
			const rating = branches.ratings.get(key);
			const flow = at(branches.flows?.get(key), step);
			const ends = network?.endsOf.get(key) ?? [];
			if (rating === 0) {
				rows.push(
					[valueLabel(branches), t`No capacity`],
					[t`Limit`, t`${i18n.number(0)} MW`],
				);
				note = t`The solve gave it no capacity, so it carries nothing and has no loading.`;
			} else if (value != null) {
				rows.push([valueLabel(branches), formatted(branches, key, value)]);
			} else if (flowView && rating != null && rating > 0) {
				const limit =
					type === "link" && flow != null && flow < 0
						? at(branches.backward.get(key), step)
						: at(branches.limits.get(key), step);
				if (limit == null)
					rows.push([valueLabel(branches), t`No usable capacity at this step`]);
			}
			if (flowView && flow != null && rating !== 0) {
				rows.push([
					bucketed ? t`Mean net flow` : t`Flow`,
					t`${number(Math.abs(flow), 0)} MW`,
				]);
				const [from = "", to = ""] = flow >= 0 ? ends : [ends[1], ends[0]];
				if (flow !== 0) rows.push([t`Direction`, `${from} → ${to}`]);
				const limit =
					type === "link" && flow < 0
						? at(branches.backward.get(key), step)
						: at(branches.limits.get(key), step);
				if (limit != null)
					rows.push([t`Limit`, t`${number(Math.abs(limit), 0)} MW`]);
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
			const top = held.reduce<(typeof held)[number] | undefined>(
				(most, each) =>
					most === undefined || each.value > most.value ? each : most,
				undefined,
			);
			if (top)
				rows.push([
					t`Busiest`,
					t`${branchName(top.key)} at ${formatted(branches, top.key, top.value)}`,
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
	} else if ((layer === "buses" || layer === "bus-dots") && buses) {
		// A spot holding several buses shows the one whose value colours it.
		let top: [string, number] | undefined;
		for (const each of hover.names) {
			const value = at(buses.values.get(each), step);
			if (value != null && (top === undefined || value > top[1]))
				top = [each, value];
		}
		if (top) {
			heading = top[0];
			rows.push([valueLabel(buses), formatted(buses, top[0], top[1])]);
		}
		const token = TYPE_TOKENS[busesType ?? ""];
		if (top && token && network) {
			const count = network.ports[token].filter(({ buses: held }) =>
				held.includes(heading),
			).length;
			rows.push([typeLabel(token), i18n.number(count)]);
		}
	} else if (layer === "bubbles" && buses) {
		const { names } = hover;
		heading = t`${plural(names.length, { one: "# bus", other: "# buses" })}`;
		let top: [string, number] | undefined;
		for (const each of names) {
			const value = at(buses.values.get(each), step);
			if (value != null && (top === undefined || value > top[1]))
				top = [each, value];
		}
		if (top)
			rows.push([
				t`Highest`,
				t`${top[0]} at ${formatted(buses, top[0], top[1])}`,
			]);
		note = t`Zoom in to see each bus.`;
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
