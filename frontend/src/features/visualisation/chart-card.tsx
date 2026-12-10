import { useLingui } from "@lingui/react/macro";
import {
	keepPreviousData,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	Chart,
	ChartStoreContext,
	type ChartWindow,
	createChartStore,
	formatWindow,
	HEIGHT,
	type PlotRect,
	POSITION_LABEL_ROOM,
	sameWindow,
	slantedLabelRoom,
	timeQuery,
} from "@/components/chart";
import { positionRange } from "@/components/chart/time";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { typeLabel, typePlural } from "@/features/networks/utils";
import type { CardSearch } from "@/features/shell/tab-links";
import {
	CardContextMenu,
	CardMenuItem,
	CardMenuSeparator,
} from "@/features/visualisation/card-menu-parts";
import {
	ChartCardExport,
	ChartCardExportSubmenu,
} from "@/features/visualisation/chart-card-export";
import {
	ChartCardMenu,
	ChartCardMenuItems,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import {
	FACET_LIMIT,
	FOLDED_CARD,
	GROUPS_KEPT,
	NARROW_CARD,
	PREFERRED_PLOT,
	SMALLEST_CHART,
	SMALLEST_PLOT,
	X_LIMIT,
	ZOOM_PAUSE,
	ZOOM_STRIP_ROWS,
} from "@/features/visualisation/constants";
import { dataCsv } from "@/features/visualisation/csv";
import {
	CustomiseButton,
	type CustomiseCatalogue,
	CustomisePanel,
	type CustomiseTab,
} from "@/features/visualisation/customise";
import {
	appliedConditions,
	filterCaption,
	isFilterable,
} from "@/features/visualisation/filters";
import { rowsFor } from "@/features/visualisation/grid";
import { useChartExport } from "@/features/visualisation/use-chart-export";
import { useSharedTimeline } from "@/features/visualisation/use-linked-map";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	answeredResolution,
	authored,
	byCarrier,
	type ChartSettings,
	type ChartView,
	captionOf,
	chartView,
	dataTable,
	limitTexts,
	nameOf,
	openingChartWindow,
	shapeOf,
	titleOf,
	typesRead,
	valueQuery,
} from "@/features/visualisation/utils";
import {
	pageConditions,
	valuesQueryOptions,
} from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	FunnelIcon,
	FunnelXIcon,
	Maximize2Icon,
	PlusIcon,
	SlidersHorizontal,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// A horizontal bar chart grows by this much a row, and scrolls inside its plot.
const ROW_HEIGHT = 18;
const FULL_PANELS = 40;
const FULL_PANEL_HEIGHT = 240;
// shortcut: room under a full view's plot for its header, legend, overview strip and
// caption, fixed; measure the chart's own parts if a wrapped legend pushes the strip off.
const FULL_CHROME = 230;
// What a narrow card moves into its menu.
const MOVED = "@max-md:hidden";
// The overview strip and the gap above it, which Fit height leaves room for on a chart
// too short to draw it yet.
const STRIP_ROOM = 42;

// The positions over time a request the server refused as too large asked for.
const refusedPositions = (error: unknown, sent: ValueQuery) =>
	sent.time && problemOf(error)?.type === "/problems/query-too-large"
		? (sent.time.bucket_starts?.length ??
			sent.time.limit ??
			Number.POSITIVE_INFINITY)
		: Number.POSITIVE_INFINITY;

// The request but its window, and the resolution: two answers to it draw the same chart.
const chartOf = ({ time: _, ...rest }: ValueQuery, resolution: string) =>
	JSON.stringify([rest, resolution]);

// Whether the answer already holds one point per snapshot across the window.
function covers(answer: GroupedValues | undefined, window: ChartWindow) {
	const time = answer?.time;
	return (
		time?.starts != null &&
		time.starts.length === time.limit &&
		time.offset <= window.offset &&
		time.offset + time.limit >= window.offset + window.length
	);
}

const Band = { Unmeasured: 0, Narrow: 1, Folded: 2, Wide: 3 } as const;
type Band = (typeof Band)[keyof typeof Band];

export interface ChartCardProps {
	project: string;
	name: string;
	network: Network;
	settings: ChartSettings;
	/** The current version rather than an earlier one, which a retirement moves on. */
	current: boolean;
	/** The chart reads results the version does not hold yet, so it asks for a solve. */
	unsolved?: boolean;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	catalogue: CustomiseCatalogue;
	handle?: ReactNode;
	/**
	 * The card's menu, given Reset to preset, undefined where the card cannot be reset.
	 * Its ⋯ button and a right-click on the card both open it.
	 */
	menu?: (onReset: (() => void) | undefined) => ChartCardMenuProps;
	/** Opens the card's editor; left out in the editor itself. */
	onEdit?: (search?: CardSearch) => void;
	/** In the editor: where its settings go, on which tab, and how to hide them. */
	editor?: {
		panel: HTMLElement | null;
		tab: CustomiseTab;
		onTab: (tab: CustomiseTab) => void;
		onHide: () => void;
		/** The type the card reads, as its answer names it, for the editor's heading. */
		onType: (type: string | undefined) => void;
	};
	/** Saves a change to the card's settings. */
	onChange: (change: Partial<ChartSettings>) => void;
	/** Puts the card's preset back. */
	onReset: () => void;
	/** The height a full view gives the card; left out, the card fills its place in the grid. */
	fullHeight?: number;
	/** Set to what Fit height would make the card's rows, at its width now. */
	fitRef?: RefObject<(() => number | undefined) | undefined>;
	/** The first time the card draws its data. */
	onFirstDraw?: () => void;
	onStartOver?: () => void;
}

export function ChartCard({
	project,
	name,
	network,
	settings,
	carriers,
	catalogue,
	current,
	unsolved = false,
	handle,
	menu,
	onEdit,
	editor,
	onChange,
	onReset: resetPreset,
	fullHeight,
	fitRef,
	onFirstDraw,
	onStartOver,
}: ChartCardProps) {
	const { t, i18n } = useLingui();
	const titleId = useId();
	const words = useMemo(
		() => ({
			descriptions: [...catalogue.descriptions, ...catalogue.referenced],
			carriers,
			framework: network.framework,
			presets: catalogue.presets,
		}),
		[
			catalogue.descriptions,
			catalogue.referenced,
			catalogue.presets,
			carriers,
			network.framework,
		],
	);
	const title = titleOf(i18n, settings, words);
	const period = network.timesteps ?? [];
	const overTime = settings.x === "time";
	const [cardRef, near] = useNearViewport<HTMLElement>();
	const [card, setCard] = useState<HTMLElement | null>(null);
	const ref = useCallback(
		(node: HTMLElement | null) => {
			cardRef(node);
			setCard(node);
		},
		[cardRef],
	);
	// Which of the header's widths the card is under, not its width: a resize draws the card
	// again only when it crosses one, and its plot follows its own size.
	const [band, setBand] = useState<Band>(Band.Unmeasured);
	useLayoutEffect(() => {
		if (card === null) return;
		const rem =
			Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
			16;
		const bandOf = (width: number): Band =>
			width === 0
				? Band.Unmeasured
				: width < NARROW_CARD * rem
					? Band.Narrow
					: width < FOLDED_CARD * rem
						? Band.Folded
						: Band.Wide;
		// Measured before paint: the observer's first report renders after it, and the header
		// would show its narrow layout for a frame.
		setBand(bandOf(card.clientWidth));
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setBand(bandOf(entry.contentRect.width));
		});
		observer.observe(card);
		return () => observer.disconnect();
	}, [card]);
	const folded = band !== Band.Wide;
	// The full view's card has no menu to take the header's actions, so it keeps them.
	const narrow =
		(band === Band.Unmeasured || band === Band.Narrow) && menu !== undefined;
	const header = useRef<HTMLElement>(null);
	const [body, setBody] = useState<HTMLDivElement | null>(null);
	const [content, setContent] = useState<HTMLDivElement | null>(null);
	// The plot takes the card's height left after everything else it shows.
	const [plot, setPlot] = useState(PREFERRED_PLOT);
	const plotNow = useRef(plot);
	// The width the chart draws at, wider than the card when its bars scroll.
	const drawnWidth = useRef(0);

	// Undefined until a zoom: the chart opens on the first week of a sub-daily period.
	const [askedZoom, setAsked] = useState<ChartWindow | null>();
	const [shownZoom, setShown] = useState<ChartWindow | null>();
	const [resets, setResets] = useState(0);
	const customiseRef = useRef<HTMLButtonElement>(null);
	const [filtersAsked, setFiltersAsked] = useState(0);
	const noSnapshots = overTime && period.length === 0;
	const ready =
		near &&
		!unsolved &&
		settings.value !== null &&
		!noSnapshots &&
		(!overTime || band !== Band.Unmeasured);
	const panels = fullHeight === undefined ? FACET_LIMIT : FULL_PANELS;
	const inGrid = fullHeight === undefined;
	const groups = inGrid ? GROUPS_KEPT[settings.cols] : X_LIMIT;
	const { conditions, window: pageWindow } = usePageFilter();
	const expression = settings.value?.expression;
	const formulaShape = useMemo(
		() =>
			expression === undefined
				? undefined
				: shapeOf(
						expression,
						catalogue.descriptions,
						catalogue.measures,
						catalogue.builtIns,
					),
		[
			expression,
			catalogue.descriptions,
			catalogue.measures,
			catalogue.builtIns,
		],
	);
	// A chart by a category reads the page's window, reduced.
	const reducedWindow =
		!overTime && pageWindow
			? { offset: pageWindow.offset, limit: pageWindow.length }
			: undefined;
	// A resolution steps down only once the server refuses it: the series an answer
	// holds are known only to the server, and differ by window.
	const shape = JSON.stringify([
		valueQuery(settings, network.framework, reducedWindow, panels, groups),
		conditions,
		pageWindow,
	]);
	// The chart whose first week held no values, which opens on the whole period instead.
	const [emptyWeek, setEmptyWeek] = useState<string>();
	const firstWeek = useMemo(
		() => openingChartWindow(settings, period),
		[settings, period],
	);
	const opening =
		overTime && pageWindow
			? pageWindow
			: emptyWeek === shape
				? null
				: firstWeek;
	const home = overTime ? pageWindow : null;
	const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
	// A new page window replaces the card's own zoom.
	const pageKey = JSON.stringify(pageWindow);
	const [zoomPageKey, setZoomPageKey] = useState(pageKey);
	if (zoomPageKey !== pageKey) {
		setZoomPageKey(pageKey);
		setAsked(undefined);
		setShown(undefined);
	}
	// A change from outside the card asks for a zoom the answer held had covered.
	const [askedShape, setAskedShape] = useState(shape);
	if (askedShape !== shape) {
		setAskedShape(shape);
		if (
			zoomPageKey === pageKey &&
			askedZoom === undefined &&
			shownZoom !== undefined
		)
			setAsked(shownZoom);
	}
	const asked =
		askedZoom === undefined || zoomPageKey !== pageKey ? opening : askedZoom;
	const shown =
		shownZoom === undefined || zoomPageKey !== pageKey ? opening : shownZoom;
	// The chart reads its window only when it mounts, so each mount gets a store of its own.
	const chartKey = `${resets}:${overTime ? pageKey : ""}:${opening?.offset}:${opening?.length}`;
	const [mounted, setMounted] = useState(() => ({
		key: chartKey,
		store: createChartStore(shown, home),
	}));
	let store = mounted.store;
	if (mounted.key !== chartKey) {
		store = createChartStore(shown, home);
		setMounted({ key: chartKey, store });
	}
	const [caps, setCaps] = useState<{
		shape: string;
		points: Record<string, number>;
	}>();
	const capOf = (window: ChartWindow | null) =>
		(caps?.shape === shape ? caps.points[JSON.stringify(window)] : undefined) ??
		Number.POSITIVE_INFINITY;
	const capAt = (window: ChartWindow | null, refused: number) => {
		if (!Number.isFinite(refused) || refused > capOf(window)) return;
		setCaps((held) => ({
			shape,
			points: {
				...(held?.shape === shape ? held.points : {}),
				[JSON.stringify(window)]: refused - 1,
			},
		}));
	};
	const request = (window: ChartWindow | null): ValueQuery => ({
		...valueQuery(
			settings,
			network.framework,
			overTime
				? timeQuery(period, settings.resolution, window, capOf(window))
				: reducedWindow,
			panels,
			groups,
		),
		...pageConditions(conditions),
	});
	const asking = request(asked);
	const identity = chartOf(asking, settings.resolution);
	const answeredFor = useRef<string>(undefined);
	// The request behind the answer held, which a placeholder still draws.
	const answeredBy = useRef<ValueQuery>(undefined);
	const query = useQuery({
		...valuesQueryOptions(project, name, network, asking),
		enabled: ready,
		placeholderData: (previous) =>
			answeredFor.current === identity ? previous : undefined,
	});
	if (query.data !== undefined && !query.isPlaceholderData) {
		answeredFor.current = identity;
		answeredBy.current = asking;
	}
	// The whole period, for the overview strip; the same query while the chart shows it.
	const wholeRequest = request(null);
	const whole = useQuery({
		...valuesQueryOptions(project, name, network, wholeRequest),
		enabled: ready && overTime,
		placeholderData: keepPreviousData,
	});
	const wholeBy = useRef<ValueQuery>(undefined);
	if (whole.data !== undefined && !whole.isPlaceholderData)
		wholeBy.current = wholeRequest;
	// Set while rendering, so the refusal never shows before the coarser request.
	capAt(asked, refusedPositions(query.error, asking));
	capAt(null, refusedPositions(whole.error, wholeRequest));
	const wholeDrawn =
		wholeBy.current &&
		chartOf(wholeBy.current, settings.resolution) ===
			chartOf(wholeRequest, settings.resolution)
			? wholeBy.current
			: wholeRequest;

	const held = useRef(query.data);
	const committed = query.isPlaceholderData ? undefined : query.data;
	// The zoom timer reads the answer a committed render drew, not one a render discarded.
	useEffect(() => {
		held.current = committed;
	}, [committed]);
	useEffect(() => () => clearTimeout(pause.current), []);
	// A zoom paused under an earlier page window is dropped when its timer fires.
	const committedPageKey = useRef(pageKey);
	useEffect(() => {
		committedPageKey.current = pageKey;
	}, [pageKey]);
	// A change of options starts the chart over, on its opening window with no hidden entries.
	const startOver = () => {
		clearTimeout(pause.current);
		setAsked(undefined);
		setShown(undefined);
		setResets((count) => count + 1);
		onStartOver?.();
	};
	// An earlier version shows the saved rows but never changes them.
	const onReset =
		current || settings.filter.conditions.length === 0
			? () => {
					startOver();
					resetPreset();
				}
			: undefined;
	const onWindowChange = useCallback((window: ChartWindow | null) => {
		setShown(window);
		clearTimeout(pause.current);
		const key = committedPageKey.current;
		pause.current = setTimeout(() => {
			if (key !== committedPageKey.current) return;
			if (window === null || !covers(held.current, window)) setAsked(window);
		}, ZOOM_PAUSE);
	}, []);

	const view = useMemo(
		() =>
			query.data &&
			chartView(i18n, query.data, settings, period, byCarrier(carriers)),
		[i18n, query.data, settings, period, carriers],
	);
	const wholeView = useMemo(
		() =>
			whole.data &&
			chartView(i18n, whole.data, settings, period, byCarrier(carriers)),
		[i18n, whole.data, settings, period, carriers],
	);
	const refreshing = useRefreshRetired(project, name, current, query.error);
	const error = refreshing ? null : query.error;
	// A page's window is kept even where it holds no values: the card says so.
	if (
		askedZoom === undefined &&
		shownZoom === undefined &&
		opening !== null &&
		opening !== pageWindow &&
		emptyWeek !== shape &&
		!query.isPlaceholderData &&
		view?.empty &&
		error === null
	)
		setEmptyWeek(shape);

	const drawn = view && error === null && !view.empty ? view : undefined;
	// A zoom that fails or holds nothing keeps the last chart, and with it Reset zoom.
	const last = useRef<{ view: ChartView; chart: string; request: ValueQuery }>(
		undefined,
	);
	if (drawn)
		last.current = {
			view: drawn,
			chart: identity,
			request: answeredBy.current ?? asking,
		};
	const kept =
		drawn ??
		(asked !== null &&
		!sameWindow(asked, pageWindow) &&
		last.current?.chart === identity
			? last.current.view
			: undefined);
	// A window beyond the slice held draws from the whole period until its own slice lands.
	const target = shown ?? { offset: 0, length: period.length };
	const slice = kept?.time;
	const beyond =
		slice != null &&
		(slice.offset > target.offset ||
			slice.offset + slice.limit < target.offset + target.length);
	const chart = near ? ((beyond ? wholeView : undefined) ?? kept) : undefined;
	const resolution = useMemo(
		() => answeredResolution(period, chart?.time),
		[period, chart?.time],
	);

	const caption =
		settings.value && captionOf(i18n, settings, settings.value, resolution);
	const filtered = filterCaption(i18n, settings, words);
	const problem = problemOf(error);
	const filterable = isFilterable(settings, network.framework);
	const typeNoun = typePlural(catalogue.framework, settings.componentType);
	const reduced = formulaShape?.components === false;
	// A filter that keeps no component answers no rows, or, ungrouped, one row of nulls
	// over no component type. One whose components hold no value is Nothing to chart.
	// A formula reduced over its components names no type either way, so it never says.
	const noRows =
		!reduced &&
		query.data !== undefined &&
		!query.isPlaceholderData &&
		(query.data.series.length === 0 || query.data.component_types.length === 0);
	let state: ReactNode = null;
	if (settings.value === null)
		state = (
			<ChartCardState
				title={t`Set up this chart`}
				action={
					onEdit && (
						<Button variant="ghost" onClick={() => onEdit()}>
							<SlidersHorizontal />
							{t`Customise`}
						</Button>
					)
				}
			>
				{t`Pick a component and a value to start.`}
			</ChartCardState>
		);
	else if (unsolved)
		state = (
			<ChartCardState>{t`Solve the network to see results.`}</ChartCardState>
		);
	else if (!near) state = <ChartCardLoading title={title} fill={inGrid} />;
	else if (noSnapshots)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{t`This network has no snapshots.`}
			</ChartCardState>
		);
	else if (
		noRows &&
		!chart &&
		error === null &&
		(appliedConditions(settings, network.framework).length > 0 ||
			conditions.length > 0)
	)
		state = (
			<ChartCardState
				title={t`No ${typeNoun} match these filters`}
				action={
					current &&
					appliedConditions(settings, network.framework).length > 0 && (
						<Button
							variant="ghost"
							onClick={() => {
								startOver();
								onChange({ filter: { ...settings.filter, conditions: [] } });
								// The button goes with its state, so the focus goes to Customise, or
								// in the editor to the header's first button.
								(
									customiseRef.current ??
									header.current?.querySelector<HTMLElement>("button")
								)?.focus();
							}}
						>
							<FunnelXIcon />
							{t`Clear filters`}
						</Button>
					)
				}
			/>
		);
	else if (view?.empty && error === null && !query.isPlaceholderData)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{reducedWindow || (asked !== null && sameWindow(asked, pageWindow))
					? t`Nothing to show for this period.`
					: t`No component gives this formula a value.`}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/query-too-large")
		state = (
			<ChartCardState
				title={t`Too much data`}
				action={
					filterable &&
					current && (
						<Button
							variant="ghost"
							onClick={() => {
								if (!editor) return onEdit?.({ tab: "filters" });
								editor.onTab("filters");
								setFiltersAsked((count) => count + 1);
							}}
						>
							<PlusIcon />
							{t`Add a filter`}
						</Button>
					)
				}
			>
				<p>{problem.detail}</p>
				{filterable && current && <p>{t`Narrow it with a filter.`}</p>}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/invalid-derived-values")
		state = (
			<ChartCardState title={t`This formula could not be worked out`}>
				{problem.detail}
			</ChartCardState>
		);
	else if (error !== null)
		state = (
			<ChartCardState>
				<ReadFailed
					error={error}
					onRetry={() => void query.refetch()}
					className="items-center"
				/>
			</ChartCardState>
		);
	else if (!chart) state = <ChartCardLoading title={title} fill={inGrid} />;

	const positions = chart?.props.positions;
	// With its dashboard's timelines linked, a chart over time marks the maps' time with
	// its crosshair, as a pointer over it would.
	const timeline = useSharedTimeline(`${project}/${name}`);
	const marked =
		timeline.linked && overTime && timeline.snapshot !== null
			? timeline.snapshot
			: null;
	useEffect(() => {
		if (marked === null || positions?.kind !== "time") return;
		const { snapshots } = positions;
		const [start, end] = positionRange(
			snapshots,
			store.getState().window,
			period.length,
		);
		let at = -1;
		for (
			let index = start;
			index < Math.min(end, snapshots.length);
			index += 1
		) {
			if ((snapshots[index]?.index ?? 0) > marked) break;
			at = index;
		}
		store.getState().hover(at < start ? null : at - start);
	}, [marked, positions, store, period.length]);
	const rows =
		settings.type === "bar" && positions?.kind === "groups"
			? positions.names.length * ROW_HEIGHT
			: 0;
	let height: number | undefined = Math.max(inGrid ? plot : HEIGHT, rows);
	if (chart?.props.facets)
		height = fullHeight === undefined ? undefined : FULL_PANEL_HEIGHT;
	else if (fullHeight !== undefined)
		height = Math.max(HEIGHT, rows, fullHeight - FULL_CHROME);
	const stripHidden = inGrid && overTime && settings.rows < ZOOM_STRIP_ROWS;
	// A facet's turned labels are in its panel, which the content holds already.
	const turnable =
		(settings.type === "column" || settings.type === "stacked-column") &&
		positions?.kind === "groups" &&
		!chart?.props.facets;
	const fits = inGrid && !chart?.props.facets;
	useLayoutEffect(() => {
		if (!fits || body === null || content === null) return;
		const measure = () => {
			const chrome = content.offsetHeight - plotNow.current;
			const next = Math.max(
				SMALLEST_PLOT,
				Math.floor(body.clientHeight - chrome),
			);
			if (Math.abs(next - plotNow.current) < 1) return;
			plotNow.current = next;
			setPlot(next);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(body);
		observer.observe(content);
		return () => observer.disconnect();
	}, [fits, body, content]);
	useLayoutEffect(() => {
		if (fitRef === undefined) return;
		fitRef.current = () => {
			if (content === null || header.current === null) return undefined;
			const chrome =
				content.offsetHeight - plotNow.current + (stripHidden ? STRIP_ROOM : 0);
			const labelRoom =
				turnable && positions?.kind === "groups"
					? slantedLabelRoom(positions.names, drawnWidth.current)
					: 0;
			// The card's border, top and bottom.
			const wanted =
				header.current.offsetHeight + chrome + PREFERRED_PLOT + labelRoom + 2;
			return Math.max(
				rowsFor(wanted, SMALLEST_CHART.rows),
				overTime ? ZOOM_STRIP_ROWS : 0,
			);
		};
	});
	const drew = useRef(false);
	const [plotted, setPlotted] = useState(false);
	const notePlot = useCallback((plot: PlotRect) => {
		drawnWidth.current = plot.x + plot.width + POSITION_LABEL_ROOM;
		if (plot.width > 0) setPlotted(true);
	}, []);
	useEffect(() => {
		if (!chart || drew.current) return;
		// Fit height reads turned labels at the width the panel draws at.
		if (turnable && !plotted) return;
		drew.current = true;
		onFirstDraw?.();
	});
	const answered = query.isPlaceholderData ? undefined : query.data;
	// The types the value reads, which a custom statistic may take from another type.
	const read =
		answered?.component_types ??
		(settings.value ? typesRead(settings.value.expression) : []);
	const several = read.length > 1;
	const componentType = catalogue.types.find(
		({ component_type }) =>
			component_type === (read.length === 1 ? read[0] : settings.componentType),
	);
	const along = overTime ? undefined : chart?.keys[0];
	const setLimit = (xLimit: ChartSettings["xLimit"]) => onChange({ xLimit });
	// What the x axis lays out, in the design's words: "lines" for each component, or
	// the type a grouping names.
	const groupType = catalogue.descriptions
		.flatMap(({ fields }) => fields)
		.find(({ name }) => name === settings.x)?.references?.component_types?.[0];
	const named =
		settings.x === "component"
			? componentType
			: catalogue.types.find(
					({ component_type }) => component_type === groupType,
				);
	const noun = named
		? typeLabel(named.url_token).toLocaleLowerCase()
		: t`${settings.x} groups`;
	const ranked = settings.value ? nameOf(i18n, settings.value) : "";
	// A written formula, or a name its author gave it, keeps its case.
	const by =
		(settings.value && authored(settings.value)) ||
		(ranked.length > 1 && ranked[1] === ranked[1]?.toLocaleUpperCase())
			? ranked
			: ranked.charAt(0).toLocaleLowerCase() + ranked.slice(1);
	// An answer tells whether the axis is long; without one, only a choice to undo shows.
	const limited =
		settings.x !== "time" &&
		settings.x !== "" &&
		(along ? along.total > groups : settings.xLimit !== "largest");
	const total = along && i18n.number(along.total);
	const top = i18n.number(groups);
	const limitLine =
		limited && along && settings.xLimit === "all"
			? t`All ${total} ${noun}, by ${by}`
			: undefined;
	const largest =
		limited && along && settings.xLimit !== "all"
			? t`largest ${top} of ${total}`
			: undefined;
	const captioned =
		[caption, largest].filter((part) => !!part).join(" · ") || undefined;
	const keyLimits = chart
		? limitTexts(
				i18n,
				chart.keys.filter((key) => !limited || key !== along),
			)
		: [];
	// A failed Show all keeps its way back to the largest groups.
	const limits = limited && (
		<div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-muted-foreground text-xs">
			{limitLine && <span>{limitLine}</span>}
			{settings.xLimit === "all" || !along ? (
				<ChartCardLimit onClick={() => setLimit("largest")}>
					{t`Show the top ${top}`}
				</ChartCardLimit>
			) : (
				<ChartCardLimit onClick={() => setLimit("all")}>
					{t`Show all ${total}`}
				</ChartCardLimit>
			)}
		</div>
	);
	const typeName = componentType && typeLabel(componentType.url_token);
	const shownType = several ? t`Several types` : typeName;
	const onType = editor?.onType;
	useEffect(() => onType?.(shownType), [onType, shownType]);
	const glyph = componentType && (
		<ComponentGlyph glyph={componentType.display.glyph} />
	);
	const dataDisabled = settings.value === null || noSnapshots || unsolved;
	const tableRequest = beyond
		? wholeDrawn
		: overTime &&
				!sameWindow(asked, pageWindow) &&
				last.current?.chart === identity
			? last.current.request
			: asking;
	const queryClient = useQueryClient();
	const exporter = useChartExport({
		network: name,
		title,
		subtitle: [
			[several ? t`Several types` : typeName, captioned]
				.filter(Boolean)
				.join(" · "),
			(overTime || answered?.varies_over_time) &&
				formatWindow(
					i18n,
					period,
					overTime ? shown : reducedWindow ? pageWindow : null,
				),
		].filter((line): line is string => typeof line === "string" && line !== ""),
		notes: [limitLine, ...keyLimits].filter((line) => line !== undefined),
		csv: async () =>
			dataCsv(
				dataTable(
					i18n,
					await queryClient.fetchQuery(
						valuesQueryOptions(project, name, network, {
							...tableRequest,
							limits: {},
						}),
					),
					settings,
					period,
					carriers,
					shown,
				),
				overTime,
			),
		chart: chart && {
			type: settings.type,
			title,
			...chart.props,
			height,
			period: overTime ? period : undefined,
		},
		store,
	});
	const menuProps = menu?.(onReset);
	// The header's actions as menu items: a narrow header moves them into the ⋯ menu, and
	// the right-click menu always has them.
	const ownActions = (
		<>
			<CardMenuItem onClick={() => onEdit?.()}>{t`Customise`}</CardMenuItem>
			<ChartCardExportSubmenu
				disabled={dataDisabled || exporter.busy}
				noImage={!chart}
				onExport={exporter.run}
			/>
			<CardMenuItem onClick={() => onEdit?.({ panel: "hidden" })}>
				{t`Full view`}
			</CardMenuItem>
			<CardMenuSeparator />
		</>
	);
	const section = (
		<section
			ref={ref}
			data-slot="chart-card"
			aria-labelledby={titleId}
			className={cn(
				"@container flex min-w-0 flex-col rounded-xl border border-transparent bg-card",
				inGrid && "h-full",
			)}
			style={inGrid ? undefined : { minHeight: fullHeight }}
		>
			<header
				ref={header}
				className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5 text-sm"
			>
				{handle}
				{several ? (
					<span className="shrink-0 font-medium">{t`Several types`}</span>
				) : (
					componentType &&
					(narrow ? (
						<Tooltip>
							<TooltipTrigger
								role="img"
								aria-label={typeName}
								tabIndex={0}
								render={
									<span className="flex shrink-0 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />
								}
							>
								{glyph}
							</TooltipTrigger>
							<TooltipContent>{typeName}</TooltipContent>
						</Tooltip>
					) : (
						<>
							{glyph}
							<span className="shrink-0 font-medium">{typeName}</span>
						</>
					))
				)}
				{(several || (componentType && !narrow)) && (
					<span aria-hidden className="text-muted-foreground">
						/
					</span>
				)}
				<h2 id={titleId} className="flex min-w-0 font-medium">
					<OverflowTooltip
						text={title}
						focusable
						render={<span className="truncate" />}
					/>
				</h2>
				{settings.preset === null && settings.value === null && (
					<Badge variant="secondary">{t`New`}</Badge>
				)}
				<div className="ms-auto flex shrink-0 items-center gap-3 @max-2xl:gap-1">
					{editor
						? editor.panel &&
							createPortal(
								<CustomisePanel
									settings={settings}
									catalogue={catalogue}
									carriers={carriers}
									network={network}
									window={shownZoom ?? null}
									answer={answered}
									onChange={(change) => {
										startOver();
										onChange(change);
									}}
									onReset={onReset}
									readOnly={!current}
									tab={editor.tab}
									onTab={editor.onTab}
									onHide={editor.onHide}
									filtersAsked={filtersAsked}
								/>,
								editor.panel,
							)
						: onEdit && (
								<CustomiseButton
									settings={settings}
									catalogue={catalogue}
									network={network}
									folded={folded}
									className={menu && MOVED}
									triggerRef={customiseRef}
									onClick={() => onEdit()}
								/>
							)}
					<ChartCardExport
						disabled={dataDisabled || exporter.busy}
						noImage={!chart}
						onExport={exporter.run}
						folded={folded}
						className={menu && MOVED}
					/>
					{onEdit && (
						<Tooltip disabled={!folded}>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={t`Full view`}
										className={menu && MOVED}
										onClick={() => onEdit({ panel: "hidden" })}
									/>
								}
							>
								<Maximize2Icon />
							</TooltipTrigger>
							<TooltipContent>{t`Full view`}</TooltipContent>
						</Tooltip>
					)}
					{menuProps && (
						<ChartCardMenu
							{...menuProps}
							moved={narrow ? ownActions : undefined}
						/>
					)}
				</div>
			</header>
			<ChartCardBody grid={inGrid} viewportRef={setBody}>
				<div ref={setContent} className="flex min-w-0 flex-col gap-2 p-4">
					{chart ? (
						<ChartStoreContext value={store}>
							<Chart
								key={chartKey}
								type={settings.type}
								title={title}
								{...chart.props}
								onPlot={notePlot}
								height={height}
								maxHeight={inGrid ? plot : undefined}
								period={overTime ? period : undefined}
								silhouette={
									overTime && !stripHidden ? wholeView?.silhouette : undefined
								}
								onWindowChange={overTime ? onWindowChange : undefined}
								caption={captioned}
								whole
							/>
						</ChartStoreContext>
					) : inGrid ? (
						<div className="flex flex-col" style={{ minHeight: plot }}>
							{state}
						</div>
					) : (
						state
					)}
					{chart && state}
					{chart ? (
						<div className="flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs">
							{limits}
							{keyLimits.map((line) => (
								<span key={line}>{line}</span>
							))}
							{conditions.length > 0 &&
								answered?.ignored_page_keys.map((key) => (
									<span key={`page:${key}`}>{t`Not filtered by ${key}`}</span>
								))}
							{filtered && (
								<p className="flex min-w-0 items-center gap-1.5">
									<FunnelIcon aria-hidden className="size-3.5 shrink-0" />
									<span className="truncate" title={filtered}>
										{filtered}
									</span>
								</p>
							)}
						</div>
					) : (
						limits
					)}
				</div>
			</ChartCardBody>
			{exporter.frame}
		</section>
	);
	return menuProps ? (
		<CardContextMenu
			items={<ChartCardMenuItems {...menuProps} moved={ownActions} />}
			render={section}
		/>
	) : (
		section
	);
}

function ChartCardLimit({
	onClick,
	children,
}: {
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="cursor-pointer rounded-sm text-foreground-secondary underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
		>
			{children}
		</button>
	);
}

function ChartCardLoading({ title, fill }: { title: string; fill: boolean }) {
	const { t } = useLingui();
	return (
		<div
			role="status"
			aria-label={t`Loading ${title}`}
			className={cn("flex flex-col gap-3", fill ? "min-h-0 flex-1" : "h-70")}
		>
			<Skeleton className="w-full flex-1 bg-foreground/8" />
			<Skeleton className="h-3 w-1/2 bg-foreground/8" />
		</div>
	);
}

export function ChartCardFill(props: Omit<ChartCardProps, "fullHeight">) {
	const [area, setArea] = useState<HTMLDivElement | null>(null);
	const [height, setHeight] = useState(0);
	useLayoutEffect(() => {
		if (area === null) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setHeight(entry.contentRect.height);
		});
		observer.observe(area);
		return () => observer.disconnect();
	}, [area]);
	return (
		<ScrollArea
			ref={setArea}
			className="min-h-0 min-w-0 flex-1"
			// A bar chart's pinned value axis sits at the bottom, which a fade would hide.
			style={{ "--scroll-fade-b-size": "0px" } as CSSProperties}
		>
			<ChartCard {...props} fullHeight={height} />
		</ScrollArea>
	);
}

// In the grid the card's height is fixed, so what does not fit scrolls.
function ChartCardBody({
	grid,
	viewportRef,
	children,
}: {
	grid: boolean;
	viewportRef: (element: HTMLDivElement | null) => void;
	children: ReactNode;
}) {
	return grid ? (
		<ScrollArea
			className="min-h-0 flex-1"
			viewportRef={viewportRef}
			data-slot="chart-card-body"
		>
			{children}
		</ScrollArea>
	) : (
		children
	);
}
