import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
	Link,
	notFound,
	useLocation,
	useNavigate,
} from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkViewPresetsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	type KeyboardEvent,
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { GridLayout, type LayoutItem } from "react-grid-layout";
import {
	gridBounds,
	type LayoutConstraint,
	minMaxSize,
} from "react-grid-layout/core";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import {
	networkOverviewQueryOptions,
	typeLabel,
} from "@/features/networks/utils";
import {
	type CardSearch,
	cardLink,
	dashboardLink,
} from "@/features/shell/tab-links";
import { AddCardMenu } from "@/features/visualisation/add-card-menu";
import { CardEditor } from "@/features/visualisation/card-editor";
import {
	CardFrame,
	CardFrameHandle,
	type CardFrameProps,
} from "@/features/visualisation/card-frame";
import {
	CardContextMenu,
	CardMenuItem,
	CardMenuSeparator,
} from "@/features/visualisation/card-menu-parts";
import {
	chartPresets,
	duplicateCard,
	metricLabel,
	newCard,
	resetChart,
	settingsOf,
	tableTitle,
	updateChart,
} from "@/features/visualisation/cards";
import {
	ChartCard,
	ChartCardFill,
	type ChartCardProps,
} from "@/features/visualisation/chart-card";
import {
	ChartCardMenu,
	ChartCardMenuItems,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
import {
	CARD_EDGES,
	CARD_GAP,
	CARD_ROW,
	GRID_HALVES,
	NO_PERIOD,
	SMALLEST_CHART,
} from "@/features/visualisation/constants";
import { CustomisePanel } from "@/features/visualisation/customise";
import { DashboardTabs } from "@/features/visualisation/dashboard-tabs";
import {
	type CardEditing,
	type PageSearch,
	savedLink,
	sayGone,
	windowAt,
} from "@/features/visualisation/dashboards";
import { followedType } from "@/features/visualisation/filters";
import {
	cardHeight,
	cardWidth,
	drawnCols,
	stepCols,
	unfitted,
} from "@/features/visualisation/grid";
import {
	arrange,
	type Drag,
	readingOrder,
	stepCard,
	swappingCompactor,
} from "@/features/visualisation/layout";
import { MapCard } from "@/features/visualisation/map-card";
import { MapSettings } from "@/features/visualisation/map-settings";
import { mapTitle } from "@/features/visualisation/map-views";
import { MeritCard } from "@/features/visualisation/merit-card";
import { MetricCard } from "@/features/visualisation/metric-card";
import { MetricSettings } from "@/features/visualisation/metric-settings";
import type {
	Card,
	CardContent,
	ChartCardCols,
	Dashboard,
} from "@/features/visualisation/model";
import { PageFilter } from "@/features/visualisation/page-filter";
import { PlaceholderCard } from "@/features/visualisation/placeholder-card";
import { RunSummary } from "@/features/visualisation/run-summary";
import { TableCard } from "@/features/visualisation/table-card";
import { TableSettings } from "@/features/visualisation/table-settings";
import { TimelineDock } from "@/features/visualisation/timeline-dock";
import { useDashboards } from "@/features/visualisation/use-dashboards";
import { useLinkedMaps } from "@/features/visualisation/use-linked-map";
import { PageFilterContext } from "@/features/visualisation/use-page-filter";
import {
	availableCharts,
	type ChartSettings,
	canReset,
	carrierLooks,
	markdownName,
	readableMeasures,
	titleOf,
} from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";
import {
	GripVerticalIcon,
	InfoIcon,
	LayoutDashboardIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export function VisualisationTab({
	project,
	name,
	version,
	dashboard,
	editing,
	page = {},
}: {
	project: string;
	name: string;
	version?: string;
	/** The id of the dashboard shown; left out where the dashboards could not be read. */
	dashboard?: string;
	/** The card open in its editor, over the dashboard. */
	editing?: CardEditing;
	/** The page filter, from the address. */
	page?: PageSearch;
}) {
	const { t } = useLingui();
	const { data: network, error } = useQuery(
		networkOverviewQueryOptions(project, name, version),
	);
	const unsaved =
		changeCount(useDraftRecord(project, name, version === undefined)) > 0;
	const [covered, setCovered] = useState(false);
	if (isApiNotFound(error)) throw notFound();
	if (network === undefined) {
		if (error) throw error;
		return null;
	}
	return (
		<div
			// The editor covers the dashboard, which stays mounted so its scroll is kept.
			inert={covered}
			aria-hidden={covered || undefined}
			className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28"
		>
			<VisualisationTabDashboards
				network={network}
				version={version}
				dashboard={dashboard}
				editing={editing}
				page={page}
				onCover={setCovered}
			>
				{network.results_run_id != null && (
					<RunSummary network={network} runId={network.results_run_id} />
				)}
				{unsaved && (
					<p className="flex items-center gap-2.5 rounded-lg border bg-brand-soft px-4 py-2 text-sm">
						<InfoIcon className="size-4 shrink-0 text-brand" />
						{t`Charts show the saved version, not your unsaved changes.`}
					</p>
				)}
			</VisualisationTabDashboards>
		</div>
	);
}

function VisualisationTabDashboards({
	network,
	version,
	dashboard,
	editing,
	page,
	onCover,
	children,
}: {
	network: Network;
	version?: string;
	dashboard?: string;
	editing?: CardEditing;
	page: PageSearch;
	onCover: (covered: boolean) => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const { project, name } = network;
	const {
		dashboards: all,
		error,
		refetch,
		actions,
		conflicts,
		saving,
		unsaved,
	} = useDashboards(
		project,
		name,
		network.framework,
		network.timesteps ?? NO_PERIOD,
	);
	// A version with no solve hides the dashboards that show results.
	const solved = network.results_run_id != null;
	const dashboards = all?.filter(
		({ needs_results }) => solved || !needs_results,
	);
	const shown = dashboards?.find(({ id }) => id === dashboard);
	const first = dashboards?.[0]?.id;
	const hidden = all?.some(({ id }) => id === dashboard) ?? false;
	const saved = all?.find(
		({ id, layout }) => layout === dashboard && id !== dashboard,
	)?.id;
	const location = useLocation();
	// A starting view saved under the id the server gave it.
	useEffect(() => {
		if (dashboard === undefined || saved === undefined || shown !== undefined)
			return;
		void navigate({
			href: savedLink(location.href, dashboard, saved),
			replace: true,
			resetScroll: false,
		});
	}, [dashboard, saved, shown, navigate, location.href]);
	// A dashboard deleted elsewhere or hidden on this version, or the dashboards read after
	// the tab opened without one.
	useEffect(() => {
		if (first === undefined || shown !== undefined || saved !== undefined)
			return;
		if (dashboard !== undefined && !hidden) sayGone();
		void navigate({
			...dashboardLink(project, name, version ?? null, first),
			replace: true,
		});
	}, [
		first,
		shown,
		saved,
		dashboard,
		hidden,
		navigate,
		project,
		name,
		version,
	]);
	if (dashboards === undefined || shown === undefined)
		return (
			<>
				<h1 className="text-title font-semibold">{t`Visualisation`}</h1>
				{children}
				{error && dashboards === undefined ? (
					<ReadFailed
						title={t`Could not load the dashboards`}
						error={error}
						onRetry={() => void refetch()}
					/>
				) : (
					<div role="status" aria-label={t`Loading dashboards`}>
						<Skeleton className="h-96 w-full rounded-xl bg-foreground/8" />
					</div>
				)}
			</>
		);
	return (
		<>
			<VisualisationTabCharts
				// A card's focus and scroll belong to its dashboard, which keeps them when
				// its starting view is first saved.
				key={shown.layout ?? shown.id}
				network={network}
				version={version}
				dashboard={shown}
				editing={editing}
				page={page}
				onCover={onCover}
				saveState={saving ? t`Saving…` : unsaved ? t`Not saved` : t`Saved`}
				onChange={(change) => actions.change(shown.id, change)}
				onRename={(next) => actions.rename(shown.id, next)}
				onLinkTimelines={(linked) => actions.setLinkTimelines(shown.id, linked)}
				notice={
					conflicts.includes(shown.id) && (
						<div
							role="alert"
							className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/8 py-1.5 ps-3 pe-2 text-sm"
						>
							<TriangleAlertIcon className="size-4 shrink-0 text-warning" />
							<span className="flex-1 font-medium">
								{t`This dashboard changed elsewhere.`}
							</span>
							<Button
								variant="outline"
								size="sm"
								onClick={() => void actions.reload(shown.id)}
							>
								{t`Reload`}
							</Button>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => void actions.overwrite(shown.id)}
							>
								{t`Overwrite with mine`}
							</Button>
						</div>
					)
				}
			>
				{children}
			</VisualisationTabCharts>
			<DashboardTabs
				project={project}
				name={name}
				version={version}
				dashboards={all ?? []}
				solved={solved}
				active={shown.id}
				actions={actions}
				state={saving ? "saving" : unsaved ? "unsaved" : "saved"}
			/>
		</>
	);
}

function VisualisationTabCover({
	onCover,
}: {
	onCover: (covered: boolean) => void;
}) {
	useLayoutEffect(() => {
		onCover(true);
		return () => onCover(false);
	}, [onCover]);
	return null;
}

// An editor's address for a chart this version does not draw.
// Leaves once: a navigation still in flight draws this again, and leaving on each draw
// would never let it land.
function VisualisationTabLeave({ onLeave }: { onLeave: () => void }) {
	const left = useRef(false);
	useEffect(() => {
		if (left.current) return;
		left.current = true;
		onLeave();
	});
	return null;
}

function VisualisationTabCharts({
	network,
	version,
	dashboard,
	editing,
	page: pageFilter,
	onCover,
	saveState,
	onChange,
	onRename,
	onLinkTimelines,
	notice,
	children,
}: {
	network: Network;
	version?: string;
	dashboard: Dashboard;
	editing?: CardEditing;
	page: PageSearch;
	/** Told whether the editor is open over the dashboard. */
	onCover: (covered: boolean) => void;
	saveState: string;
	onChange: (change: (cards: readonly Card[]) => Card[]) => void;
	onLinkTimelines: (linked: boolean) => void;
	onRename: (name: string) => Promise<void>;
	/** Shown above the cards. */
	notice: ReactNode;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const { cards } = dashboard;
	const charts = useMemo(
		() =>
			cards.flatMap((card) =>
				card.kind === "chart" ? [settingsOf(card)] : [],
			),
		[cards],
	);
	const current = version === undefined;
	const navigate = useNavigate();
	// The dashboard stays where it was scrolled while a card is edited over it.
	const edit = (card: string, search?: CardSearch, replace = false) =>
		void navigate({
			...cardLink(project, name, version ?? null, dashboard.id, card, search),
			resetScroll: false,
			replace,
		});
	// What the editor's address holds, kept as the editor moves between tabs and full view.
	const search = (): CardSearch => ({
		...(editing?.tab && { tab: editing.tab }),
		...(editing?.panel && { panel: editing.panel }),
		...(editing?.kind && { kind: editing.kind }),
	});
	// Another tab shows the settings, so it leaves full view.
	const onEditorTab = (tab: "chart" | "filters") =>
		editing &&
		edit(
			editing.card,
			{
				...(editing.kind && { kind: editing.kind }),
				...(tab === "filters" && { tab }),
			},
			true,
		);
	const closeEditor = () =>
		void navigate({
			...dashboardLink(project, name, version ?? null, dashboard.id),
			resetScroll: false,
		});
	const [panel, setPanel] = useState<HTMLElement | null>(null);
	const [editedType, setEditedType] = useState<string>();
	// A card being added lives here, unsaved, until Add.
	const adding =
		editing?.card === NEW_CARD ? (editing.kind ?? "chart") : undefined;
	const [draft, setDraft] = useState<ReturnType<typeof newCard>>();
	if (adding !== undefined && draft?.kind !== adding)
		setDraft(newCard(adding, network.results_run_id != null));
	if (adding === undefined && draft !== undefined) setDraft(undefined);
	const added = useRef<string>(undefined);
	// Closing the editor gives the focus to the card's menu.
	const lastEdited = useRef<string>(undefined);
	useEffect(() => {
		if (editing) {
			lastEdited.current = editing.card;
			return;
		}
		const card = added.current ?? lastEdited.current;
		lastEdited.current = undefined;
		added.current = undefined;
		if (!card) return;
		if (card === NEW_CARD) {
			addRef.current?.focus();
			return;
		}
		const frame = document.querySelector<HTMLElement>(
			`[data-chart-id="${CSS.escape(card)}"]`,
		);
		frame?.scrollIntoView?.({ block: "nearest" });
		frame?.querySelector<HTMLElement>("[data-chart-menu]")?.focus();
	}, [editing]);
	const [grid, setGrid] = useState<HTMLDivElement | null>(null);
	const [titleRow, setTitleRow] = useState<HTMLDivElement | null>(null);
	// 0 until measured, when every card is drawn at its own width.
	const [gridWidth, setGridWidth] = useState(0);
	useLayoutEffect(() => {
		if (grid === null) return;
		setGridWidth(grid.clientWidth);
		const observer = new ResizeObserver(() => setGridWidth(grid.clientWidth));
		observer.observe(grid);
		return () => observer.disconnect();
	}, [grid]);
	// The cards, first match first, whose ⋯ menu takes focus once one mounts; with none
	// showing, Add chart takes it.
	const [focus, setFocus] = useState<readonly string[]>();
	const addRef = useRef<HTMLButtonElement>(null);
	// A card picked up with the keyboard, and the layout while it moves.
	const [held, setHeld] = useState<{ id: string; layout: LayoutItem[] }>();
	const [resizing, setResizing] = useState<{
		id: string;
		cols: number;
		rows: number;
	}>();
	const [moving, setMoving] = useState(false);
	// The card the pointer drags, read by the compactor as the grid lays the others out.
	const dragging = useRef<Drag>(undefined);
	// The layout as a pointer drag or resize began.
	const begun = useRef<readonly LayoutItem[]>([]);
	// Escape during a pointer drag or resize puts the card back: the pointer is sent back
	// to where it was pressed on the page, as the window may have scrolled since, and
	// released there once the grid has drawn the card back, as the grid keeps the layout
	// it last drew. Nothing is saved.
	const pressed = useRef<{ x: number; y: number }>(undefined);
	const cancelled = useRef(false);
	const busy = moving || resizing !== undefined;
	useEffect(() => {
		if (!busy) return;
		const cancel = (event: globalThis.KeyboardEvent) => {
			const home = pressed.current;
			if (event.key !== "Escape" || !home) return;
			cancelled.current = true;
			const send = (type: string) =>
				document.dispatchEvent(
					new MouseEvent(type, {
						clientX: home.x - window.scrollX,
						clientY: home.y - window.scrollY,
					}),
				);
			send("mousemove");
			requestAnimationFrame(() => send("mouseup"));
		};
		window.addEventListener("keydown", cancel);
		return () => window.removeEventListener("keydown", cancel);
	}, [busy]);
	// react-grid-layout scrolls only an element with an overflow of its own, and the page
	// scrolls the window: a pointer near the window's top or bottom scrolls it here, then
	// moves again where it is so the card follows.
	useEffect(() => {
		if (!busy) return;
		let pointer: { x: number; y: number } | undefined;
		let frame = 0;
		const track = (event: MouseEvent) => {
			if (event.isTrusted) pointer = { x: event.clientX, y: event.clientY };
		};
		const step = () => {
			frame = requestAnimationFrame(step);
			// After Escape the pointer is on its way back: scrolling would send it to the edge.
			if (!pointer || cancelled.current) return;
			const over =
				pointer.y < EDGE
					? pointer.y - EDGE
					: Math.max(0, pointer.y - (window.innerHeight - EDGE));
			const before = window.scrollY;
			if (over !== 0) window.scrollBy(0, Math.round(over / 2));
			if (window.scrollY !== before)
				document.dispatchEvent(
					new MouseEvent("mousemove", {
						clientX: pointer.x,
						clientY: pointer.y,
					}),
				);
		};
		window.addEventListener("mousemove", track);
		frame = requestAnimationFrame(step);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("mousemove", track);
		};
	}, [busy]);
	const [compactor] = useState(() => swappingCompactor(() => dragging.current));
	const [announcement, setAnnouncement] = useState("");
	const instructions = useId();
	const [fits] = useState(() => new Map<string, () => void>());
	useEffect(() => {
		if (focus === undefined) return;
		const menus = focus.map((id) =>
			document.querySelector<HTMLElement>(
				`[data-chart-id="${id}"] [data-chart-menu]`,
			),
		);
		// The grid draws a card put back a render after the list holds it.
		const coming = focus.some(
			(id, at) => menus[at] === null && cards.some((card) => card.id === id),
		);
		if (coming && !menus.some((menu) => menu !== null)) return;
		const target = menus.find((menu) => menu !== null) ?? addRef.current;
		if (!target) return;
		target.focus();
		setFocus(undefined);
	});
	const solved = network.results_run_id != null;
	const access = useDraftAccess();
	const solve =
		current && access === "writer" ? (
			<Link
				to="/projects/$project/networks/$name/solve"
				params={{ project, name }}
				className={buttonVariants({ variant: "outline", size: "sm" })}
			>
				{t`Solve`}
			</Link>
		) : undefined;
	// A dashboard only of cards this build does not draw, or of Markdown, reads no values.
	const active =
		adding !== undefined ||
		cards.some(({ kind }) => kind !== "unreadable" && kind !== "markdown");
	const holdsCarriers = active && (counts.carriers ?? 0) > 0;
	// Read on every dashboard: Add card offers Map only where the framework has buses.
	const summaries = useQuery(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	// The run the summary reads, whose facts a metric shows.
	const run = useQuery({
		...getGetRunQueryOptions(network.results_run_id ?? ""),
		enabled: solved,
	});
	const facts = run.data?.facts ?? [];
	const tokens = (summaries.data?.items ?? [])
		.filter(({ url_token }) => (counts[url_token] ?? 0) > 0)
		.map(({ url_token }) => url_token);
	const descriptions = useQueries({
		queries: tokens.map((token) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, token),
			enabled: active,
		})),
	});
	const followed = [
		...new Set(
			descriptions.flatMap(({ data }) =>
				(data?.fields ?? []).flatMap((field) => followedType(field) ?? []),
			),
		),
	].flatMap(
		(type) =>
			summaries.data?.items.find(
				({ component_type, url_token }) =>
					component_type === type && !tokens.includes(url_token),
			)?.url_token ?? [],
	);
	const referenced = useQueries({
		queries: followed.map((token) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, token),
			enabled: active,
		})),
	});
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: active,
	});
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: active,
	});
	const presetCards = useQuery({
		...getListFrameworkViewPresetsQueryOptions(framework),
		enabled: active,
	});
	const presets = useMemo(
		() => chartPresets(presetCards.data?.items ?? []),
		[presetCards.data],
	);
	const carriers = useQuery({
		...getListComponentsQueryOptions(
			project,
			name,
			"carriers",
			network.version_id == null ? undefined : { version: network.version_id },
		),
		enabled: holdsCarriers,
	});
	const refreshing = useRefreshRetired(project, name, current, carriers.error);
	const looks = useMemo(
		() => carrierLooks(carriers.data?.items ?? []),
		[carriers.data],
	);

	const results = [capabilities, measures];
	const reads = [
		summaries,
		presetCards,
		...(solved ? results : []),
		...(holdsCarriers ? [carriers] : []),
	];
	const failed =
		refreshing || !active ? [] : reads.filter((read) => read.isError);
	// A type whose description fails leaves out only the charts that read it, a
	// referenced type's only its filter attributes, and on an unsolved version the
	// measures' only the charts that read one; each shows the banner.
	const undescribed = [
		...descriptions,
		...referenced,
		...(solved ? [] : results),
	].filter((read) => read.isError);
	const firstMap = cards.find((card) => card.kind === "map")?.id ?? null;
	const linkTimelines = dashboard.link_timelines !== false;
	const setTimeline = useLinkedMaps((state) => state.setTimeline);
	const timelineKey = `${network.project}/${network.name}`;
	useEffect(
		() => setTimeline(timelineKey, { linked: linkTimelines }),
		[setTimeline, timelineKey, linkTimelines],
	);
	// A merit order has no settings yet: it is added at once, following the first map.
	const add = (kind: CardContent["kind"]) => {
		if (kind !== "merit") return edit(NEW_CARD, { kind });
		onChange((held) => [
			...held,
			{ ...newCard("merit"), map: firstMap } as Card,
		]);
	};
	const noBuses = summaries.isPending
		? t`Checking whether this network has buses…`
		: summaries.data &&
				!summaries.data.items.some(({ url_token }) => url_token === "buses")
			? t`Maps are for PyPSA networks only`
			: undefined;
	const refusedKinds =
		noBuses !== undefined
			? { map: noBuses, merit: noBuses }
			: firstMap === null
				? { merit: t`Add a map first: a merit order follows one` }
				: undefined;
	const filterable = framework.toLowerCase() === "pypsa";
	const pageContext = useMemo(
		() => ({
			conditions: filterable ? (pageFilter.filter ?? []) : [],
			window: windowAt(network.timesteps ?? [], pageFilter.window),
		}),
		[filterable, pageFilter, network.timesteps],
	);
	const page = (body?: ReactNode) => (
		<PageFilterContext value={pageContext}>
			<div ref={setTitleRow} className="flex flex-wrap items-center gap-2">
				<div className="me-auto flex min-w-0 items-center gap-2 text-title">
					<h1 className="shrink-0 text-muted-foreground">{t`Visualisation`}</h1>
					<span aria-hidden className="shrink-0 text-muted-foreground">
						/
					</span>
					<VisualisationTabTitle name={dashboard.name} onRename={onRename} />
				</div>
				{firstMap !== null && (
					<Label className="flex h-8 cursor-pointer items-center gap-2 px-1 font-normal text-sm">
						<Checkbox
							checked={linkTimelines}
							onCheckedChange={(checked) => onLinkTimelines(checked)}
						/>
						{t`Link timelines`}
					</Label>
				)}
				<PageFilter
					network={network}
					page={pageFilter}
					filterable={filterable}
					descriptions={[...descriptions, ...referenced].flatMap(({ data }) =>
						data ? [data] : [],
					)}
					carriers={looks}
					onChange={({ filter, window }) =>
						void navigate({
							to: ".",
							search: (held: Record<string, unknown>) => ({
								...held,
								filter: filter?.length ? filter : undefined,
								window,
							}),
							replace: true,
							resetScroll: false,
						})
					}
				/>
				<AddCardMenu
					triggerRef={addRef}
					kinds={KINDS}
					refused={refusedKinds}
					onPick={add}
				/>
			</div>
			{children}
			{notice}
			{body}
			{linkTimelines && firstMap !== null && (
				<>
					{/* Room for the dock, so it never covers the last card. */}
					<div aria-hidden className="h-14" />
					<TimelineDock network={network} />
				</>
			)}
		</PageFilterContext>
	);
	if (cards.length === 0 && adding === undefined)
		return page(
			<AddCardBox
				heading={t`No cards yet`}
				className="h-75"
				refused={refusedKinds}
				onPick={add}
			>
				<p className="mb-2.5 text-muted-foreground text-sm">
					{t`Add a card to start this dashboard.`}
				</p>
				{editing && (
					<VisualisationTabLeave key={editing.card} onLeave={closeEditor} />
				)}
			</AddCardBox>,
		);
	if (failed.length > 0)
		return page(
			<ReadFailed
				error={failed[0]?.error}
				onRetry={() => {
					for (const read of failed) void read.refetch();
				}}
			/>,
		);
	if (
		active &&
		(reads.some((read) => read.data === undefined) ||
			[...descriptions, ...results].some(
				(read) => read.data === undefined && !read.isError,
			))
	)
		return page(
			<div role="status" aria-label={t`Loading charts`}>
				<Skeleton className="h-96 w-full rounded-xl bg-foreground/8" />
			</div>,
		);

	const kept =
		(capabilities.data?.run_measures.is_available && measures.data?.measures) ||
		[];
	const catalogue = {
		types: (summaries.data?.items ?? []).filter(
			({ url_token }) => (counts[url_token] ?? 0) > 0,
		),
		framework: summaries.data?.items ?? [],
		descriptions: descriptions.flatMap((description) =>
			description.data ? [description.data] : [],
		),
		referenced: referenced.flatMap((description) =>
			description.data ? [description.data] : [],
		),
		measures: readableMeasures(kept, measures.data?.built_ins ?? []),
		builtIns: new Set(measures.data?.built_ins.map(({ name }) => name)),
		presets,
	};
	const measureNames = catalogue.measures.map((measure) => measure.name);
	const drawn = availableCharts(
		charts,
		true,
		catalogue.descriptions,
		measureNames,
	);
	// A chart that reads results keeps its place on an unsolved version, waiting for a solve.
	const drawable = solved
		? drawn
		: availableCharts(drawn, false, catalogue.descriptions, measureNames);
	const describeFailed = undescribed.length > 0 && (
		<ReadFailed
			error={undescribed[0]?.error}
			onRetry={() => {
				for (const read of undescribed) void read.refetch();
			}}
		/>
	);
	// A card of a kind this build does not draw keeps its place, as a placeholder.
	const listed = cards.flatMap((card): (ChartSettings | Card)[] => {
		if (card.kind !== "chart") return [card];
		const settings = settingsOf(card);
		return drawn.includes(settings) ? [settings] : [];
	});
	const cellOf = new Map(cards.map(({ id, cell }) => [id, cell]));
	const laid = arrange(
		listed.map((card) => ({
			i: card.id,
			w: card.cols,
			h: card.rows,
			...cellOf.get(card.id),
		})),
	);
	const wide = held?.layout ?? laid;
	const savedOf = new Map(laid.map((item) => [item.i, item]));
	// Top to bottom as saved, so the list and the keyboard follow the grid. A card held
	// with the keyboard keeps its place in the page as it moves, or it would lose the focus.
	const shown = [...listed].sort((a, b) => {
		const one = savedOf.get(a.id);
		const two = savedOf.get(b.id);
		return one && two ? one.y - two.y || one.x - two.x : 0;
	});
	const drawnOf = (card: Card | ChartSettings) =>
		drawnCols(card.cols, gridWidth || Number.POSITIVE_INFINITY);
	// A narrow window draws cards wider than their cells, so they flow in reading order,
	// and only the keyboard moves them.
	const narrow = gridWidth > 0 && gridWidth < GRID_HALVES;
	const byId = new Map(shown.map((card) => [card.id, card]));
	const layout = (
		narrow
			? arrange(
					readingOrder(wide).flatMap((item) => {
						const card = byId.get(item.i);
						return card ? [{ i: card.id, w: drawnOf(card), h: item.h }] : [];
					}),
				)
			: wide
	).map((item): LayoutItem => {
		const card = byId.get(item.i);
		if (!card) return item;
		return {
			...item,
			minW: leastColsOf(card),
			minH: leastRowsOf(card),
			resizeHandles: CARD_EDGES,
		};
	});
	const words = {
		descriptions: [...catalogue.descriptions, ...catalogue.referenced],
		carriers: looks,
		framework,
		presets,
	};
	const titled = (card: ChartSettings | Card) =>
		!("kind" in card)
			? titleOf(i18n, card, words)
			: card.kind === "metric"
				? card.label || metricLabel(i18n, card, facts)
				: card.kind === "markdown"
					? markdownName(card.markdown)
					: card.kind === "table"
						? tableTitle(i18n, card, catalogue.descriptions)
						: card.kind === "map"
							? mapTitle(i18n, card)
							: card.kind === "merit"
								? t`Merit order`
								: card.kind === "unreadable"
									? card.label
									: "";
	const size = (id: string, change: (card: Card) => Partial<Card>) =>
		onChange((held) =>
			held.map((card) =>
				card.id === id ? ({ ...card, ...change(card) } as Card) : card,
			),
		);

	// The card in the editor: the one being added, or one on the dashboard.
	const changeEdited = (change: (held: readonly Card[]) => Card[]) =>
		adding === undefined
			? onChange(change)
			: setDraft(
					(held) => held && (change([held])[0] as typeof held | undefined),
				);
	const replaced = (next: Card) =>
		changeEdited((held) =>
			held.map((card) => (card.id === next.id ? next : card)),
		);
	const target =
		adding !== undefined
			? draft
			: editing && cards.find(({ id }) => id === editing.card);
	const editedChart =
		target?.kind !== "chart"
			? undefined
			: adding !== undefined
				? settingsOf(target)
				: shown.find(
						(card): card is ChartSettings =>
							!("kind" in card) && card.id === target.id,
					);
	const settingsPanel = editing?.panel === "hidden" ? null : panel;
	const area = gridWidth || titleRow?.clientWidth || 0;
	// A metric is drawn at its dashboard size, not stretched.
	const sized = (card: Card, content: ReactNode) => (
		<ScrollArea
			className="min-h-0 min-w-0 flex-1 rounded-xl border border-border-strong border-dashed"
			viewportClassName="*:flex *:min-h-full"
		>
			<div className="flex flex-1 flex-col items-center justify-center gap-4 p-4">
				<div
					className="group/frame max-w-full shrink-0"
					style={{
						width: area
							? cardWidth(drawnCols(card.cols, area), area)
							: undefined,
						height: cardHeight(card.rows),
					}}
				>
					{content}
				</div>
				<p className="text-muted-foreground text-xs">
					{t`Shown at the size it takes on the dashboard`}
				</p>
			</div>
		</ScrollArea>
	);
	const newHeadings: Record<CardContent["kind"], string> = {
		chart: t`New chart`,
		table: t`New table`,
		metric: t`New metric`,
		markdown: t`New Markdown`,
		map: t`New map`,
		merit: t`New merit order`,
	};
	let editorCard: ReactNode = null;
	let editorPanel: ReactNode = null;
	// A chart draws its own settings panel, so one that throws loses it; this stands in.
	let brokenPanel: ReactNode = null;
	if (editing && editedChart) {
		const onChange = (change: Partial<ChartSettings>) =>
			changeEdited((held) =>
				updateChart(held, editedChart.id, change, !current),
			);
		const onReset = () =>
			changeEdited((held) =>
				resetChart(held, editedChart.id, presets, !current),
			);
		const onHide = () => edit(editing.card, { ...search(), panel: "hidden" });
		brokenPanel = (
			<CustomisePanel
				settings={editedChart}
				catalogue={catalogue}
				carriers={looks}
				network={network}
				window={null}
				answer={undefined}
				onChange={onChange}
				onReset={onReset}
				readOnly={!current}
				tab={editing.tab ?? "chart"}
				onTab={onEditorTab}
				onHide={onHide}
			/>
		);
		editorCard = (
			<ChartCardFill
				key={editedChart.id}
				project={project}
				name={name}
				network={network}
				settings={editedChart}
				unsolved={
					!solved &&
					availableCharts(
						[editedChart],
						false,
						catalogue.descriptions,
						measureNames,
					).length === 0
				}
				carriers={looks}
				catalogue={catalogue}
				current={current}
				onChange={onChange}
				onReset={onReset}
				editor={{
					panel: settingsPanel,
					tab: editing.tab ?? "chart",
					onTab: onEditorTab,
					onType: setEditedType,
					onHide,
				}}
			/>
		);
	} else if (editing && target?.kind === "metric") {
		const label = metricLabel(i18n, target, facts);
		editorCard = sized(
			target,
			<MetricCard network={network} card={target} label={label} />,
		);
		editorPanel = (
			<MetricSettings
				key={target.id}
				card={target}
				network={network}
				catalogue={catalogue}
				carriers={looks}
				facts={facts}
				label={label}
				tab={editing.tab ?? "chart"}
				onTab={onEditorTab}
				onHide={() => edit(editing.card, { ...search(), panel: "hidden" })}
				readOnly={false}
				onChange={replaced}
			/>
		);
	} else if (editing && target?.kind === "table") {
		editorCard = (
			<div className="flex min-h-0 min-w-0 flex-1">
				<TableCard
					network={network}
					card={target}
					catalogue={catalogue}
					carriers={looks}
					onChange={replaced}
				/>
			</div>
		);
		editorPanel = (
			<TableSettings
				key={target.id}
				card={target}
				network={network}
				catalogue={catalogue}
				carriers={looks}
				tab={editing.tab ?? "chart"}
				onTab={onEditorTab}
				onHide={() => edit(editing.card, { ...search(), panel: "hidden" })}
				readOnly={false}
				onChange={replaced}
			/>
		);
	} else if (editing && target?.kind === "map") {
		editorCard = (
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<MapCard
					network={network}
					card={target}
					catalogue={catalogue}
					solve={solve}
				/>
			</div>
		);
		editorPanel = (
			<MapSettings
				key={target.id}
				card={target}
				network={network}
				catalogue={catalogue}
				onHide={() => edit(editing.card, { ...search(), panel: "hidden" })}
				onChange={replaced}
			/>
		);
	} else if (editing && target?.kind === "markdown")
		editorCard = (
			<ScrollArea
				className="min-h-0 min-w-0 flex-1 rounded-xl border border-border-strong border-dashed"
				viewportClassName="*:flex *:min-h-full"
			>
				<div className="flex flex-1 flex-col items-center justify-center p-4">
					<div
						className="w-full max-w-full"
						style={{
							width: area
								? cardWidth(drawnCols(target.cols, area), area)
								: undefined,
						}}
					>
						<Suspense>
							<MarkdownCardEditor
								key={target.id}
								card={target}
								name={titled(target) || newHeadings.markdown}
								onChange={(markdown) => replaced({ ...target, markdown })}
							/>
						</Suspense>
					</div>
				</div>
			</ScrollArea>
		);
	const canAdd =
		draft !== undefined &&
		(draft.kind === "chart"
			? draft.value !== null
			: draft.kind === "metric"
				? draft.source.kind === "run_fact" ||
					draft.source.value.expression !== ""
				: draft.kind === "markdown"
					? draft.markdown.trim() !== ""
					: draft.kind === "map"
						? refusedKinds?.map === undefined &&
							(draft.branches !== null || draft.buses !== null)
						: draft.kind === "merit"
							? true
							: draft.columns.length > 0);
	const onAdd = () => {
		if (draft === undefined) return;
		const card: Card =
			draft.kind === "metric"
				? { ...draft, label: draft.label || metricLabel(i18n, draft, facts) }
				: draft;
		if (card.kind === "chart") unfitted.add(card.id);
		onChange((held) => [...held, card]);
		added.current = card.id;
		void navigate({
			...dashboardLink(project, name, version ?? null, dashboard.id),
			resetScroll: false,
			replace: true,
		});
	};
	const editor = editing && target && editorCard && (
		<>
			<VisualisationTabCover onCover={onCover} />
			{createPortal(
				<CardEditor
					dashboardName={dashboard.name}
					heading={
						adding !== undefined
							? newHeadings[adding]
							: editedChart
								? [editedType, titled(editedChart)].filter(Boolean).join(" · ")
								: target.kind === "table"
									? [
											catalogue.types.find(
												({ component_type }) =>
													component_type === target.component_type,
											)?.url_token,
											titled(target),
										]
											.map((part, at) =>
												at === 0 && part ? typeLabel(part) : part,
											)
											.filter(Boolean)
											.join(" · ")
									: titled(target)
					}
					saveState={saveState}
					panelHidden={target.kind === "markdown" || editing.panel === "hidden"}
					onShowPanel={
						target.kind === "markdown"
							? undefined
							: () => edit(editing.card, { ...search(), panel: undefined })
					}
					onClose={closeEditor}
					panel={setPanel}
					card={
						<>
							<ErrorBoundary
								resetKey={target}
								fallback={(error, reset) => (
									<>
										<ErrorBoundaryFallback
											title={t`This card could not be drawn`}
											hint={t`Try again, or close the editor.`}
											error={error}
											onRetry={reset}
										/>
										{brokenPanel &&
											settingsPanel &&
											createPortal(brokenPanel, settingsPanel)}
									</>
								)}
							>
								{editorCard}
							</ErrorBoundary>
							{editorPanel &&
								settingsPanel &&
								createPortal(editorPanel, settingsPanel)}
						</>
					}
					adding={
						adding === undefined
							? undefined
							: { onAdd: canAdd ? onAdd : undefined }
					}
				/>,
				document.body,
			)}
		</>
	);
	const leave = editing && adding === undefined && !editorCard && (
		<VisualisationTabLeave key={editing.card} onLeave={closeEditor} />
	);
	if (shown.length === 0)
		return page(
			<>
				{describeFailed}
				{editor}
				{leave}
			</>,
		);
	const total = i18n.number(shown.length);
	const placeOf = (laidOut: readonly LayoutItem[], id: string) =>
		i18n.number(readingOrder(laidOut).findIndex((item) => item.i === id) + 1);
	// The cards in reading order, each in its cell, once any moved from where it was
	// `before`. A card the version hides, or one added or removed since, keeps its slot.
	const place = (
		laidOut: readonly LayoutItem[],
		before: readonly LayoutItem[],
	) => {
		const was = new Map(before.map((item) => [item.i, item]));
		const kept = laidOut.every(
			(item) => was.get(item.i)?.x === item.x && was.get(item.i)?.y === item.y,
		);
		if (kept) return;
		const cells = new Map(laidOut.map((item) => [item.i, item]));
		onChange((current) => {
			const own = new Map(current.map((card) => [card.id, card]));
			const order = readingOrder(laidOut)
				.map((item) => item.i)
				.filter((id) => own.has(id));
			const moved = new Set(order);
			const slots = order.values();
			return current.map((card) => {
				if (!moved.has(card.id)) return card;
				const next = own.get(slots.next().value ?? "") ?? card;
				const item = cells.get(next.id);
				return item
					? ({ ...next, cell: { x: item.x, y: item.y } } as Card)
					: next;
			});
		});
	};
	const onGripKey = (id: string, event: KeyboardEvent<HTMLElement>) => {
		const card = byId.get(id);
		if (!card) return;
		const title = titled(card);
		const pick = event.key === " " || event.key === "Enter";
		if (held?.id !== id) {
			if (!pick) return;
			event.preventDefault();
			setHeld({ id, layout: [...wide] });
			const at = placeOf(wide, id);
			setAnnouncement(t`Picked up ${title}, at position ${at} of ${total}.`);
			return;
		}
		const by =
			event.key === "ArrowDown" || event.key === "ArrowRight"
				? 1
				: event.key === "ArrowUp" || event.key === "ArrowLeft"
					? -1
					: undefined;
		if (by !== undefined) {
			event.preventDefault();
			const next = stepCard(held.layout, id, by);
			setHeld({ id, layout: next });
			const at = placeOf(next, id);
			setAnnouncement(t`${title} is at position ${at} of ${total}.`);
		} else if (pick) {
			event.preventDefault();
			setHeld(undefined);
			place(held.layout, laid);
			const at = placeOf(held.layout, id);
			setAnnouncement(t`${title} dropped at position ${at} of ${total}.`);
		} else if (event.key === "Escape") {
			event.preventDefault();
			setHeld(undefined);
			const at = placeOf(laid, id);
			setAnnouncement(t`${title} was put back at position ${at} of ${total}.`);
		}
	};
	const gripOf = (card: Card | ChartSettings, title: string) => (
		<VisualisationTabGrip
			title={title}
			instructions={instructions}
			onKeyDown={(event) => onGripKey(card.id, event)}
			onBlur={() => {
				if (held?.id !== card.id) return;
				setHeld(undefined);
				const title = titled(card);
				const at = placeOf(laid, card.id);
				setAnnouncement(
					t`${title} was put back at position ${at} of ${total}.`,
				);
			}}
		/>
	);
	const itemOfShown = new Map(layout.map((item) => [item.i, item]));
	const cellProps = (card: Card | ChartSettings) => ({
		"data-chart-id": card.id,
		"data-cols": card.cols,
		"data-rows": card.rows,
		"data-span-cols": itemOfShown.get(card.id)?.w,
		"data-span-rows": itemOfShown.get(card.id)?.h,
		className: "group/frame",
	});
	const frame = (card: Card | ChartSettings) => ({
		id: card.id,
		cols: card.cols,
		fits,
		sizing: resizing?.id === card.id ? resizing : undefined,
	});
	const sizing = (card: Card | ChartSettings, least: number) => ({
		cols: card.cols,
		onWidth: (cols: ChartCardCols) => size(card.id, () => ({ cols })),
		onTaller: () => size(card.id, (held) => ({ rows: held.rows + 1 })),
		onShorter:
			card.rows > least
				? () =>
						size(card.id, (held) => ({
							rows: Math.max(least, held.rows - 1),
						}))
				: undefined,
	});
	return page(
		<>
			{describeFailed}
			{editor}
			{leave}
			<div className="flex flex-col gap-4">
				<p id={instructions} hidden>
					{t`To pick up a chart, press Space or Enter. Move it with the arrow keys, then press Space or Enter to drop it, or Escape to cancel.`}
				</p>
				<div
					aria-live="assertive"
					aria-atomic
					data-grid-announcement
					className="sr-only"
				>
					{announcement}
				</div>
				<div
					ref={setGrid}
					data-dashboard-grid
					// The grid reports a drag only once the pointer has moved a few pixels.
					onMouseDownCapture={(event) => {
						pressed.current = {
							x: event.clientX + window.scrollX,
							y: event.clientY + window.scrollY,
						};
					}}
					className={cn(
						"relative",
						GRID_MOTION,
						(moving || resizing) && "select-none",
					)}
				>
					{(moving || resizing) && (
						<VisualisationTabColumns width={gridWidth} />
					)}
					<GridLayout
						width={gridWidth || titleRow?.clientWidth || 1280}
						layout={layout}
						gridConfig={{
							cols: 12,
							rowHeight: CARD_ROW,
							margin: [CARD_GAP, CARD_GAP],
							containerPadding: [0, 0],
						}}
						dragConfig={{
							enabled: !narrow,
							handle: "[data-drag-handle]",
							enableUserSelectHack: false,
						}}
						resizeConfig={{
							enabled: !narrow,
							handles: CARD_EDGES,
							enableUserSelectHack: false,
							handleComponent: (axis, ref) => (
								<CardFrameHandle
									axis={axis}
									ref={ref}
									onDoubleClick={
										axis === "s"
											? (event) =>
													fits.get(
														event.currentTarget.closest<HTMLElement>(
															"[data-chart-id]",
														)?.dataset.chartId ?? "",
													)?.()
											: undefined
									}
								/>
							),
						}}
						constraints={[gridBounds, widthSteps, minMaxSize]}
						compactor={compactor}
						onDragStart={(start, item) => {
							if (item) dragging.current = { id: item.i, start };
							begun.current = start;
							setMoving(true);
						}}
						onDragStop={(next) => {
							dragging.current = undefined;
							pressed.current = undefined;
							setMoving(false);
							if (cancelled.current) cancelled.current = false;
							else place(next, begun.current);
						}}
						onResizeStart={(start, _, item) => {
							begun.current = start;
							if (item) setResizing({ id: item.i, cols: item.w, rows: item.h });
						}}
						onResize={(_, __, item) =>
							item && setResizing({ id: item.i, cols: item.w, rows: item.h })
						}
						onResizeStop={(next, _, item) => {
							setResizing(undefined);
							pressed.current = undefined;
							if (cancelled.current) {
								cancelled.current = false;
								return;
							}
							const card = item && byId.get(item.i);
							if (!item || !card) return;
							const cols = item.w as ChartCardCols;
							const rows = item.h;
							if (cols !== card.cols || rows !== card.rows)
								size(item.i, () => ({ cols, rows }));
							place(next, begun.current);
						}}
					>
						{shown.map((card, index) => {
							const previous = shown[index - 1];
							const next = shown[index + 1];
							const { id } = card;
							const remove = () => {
								const at = cards.findIndex((each) => each.id === id);
								const removed = cards[at];
								if (removed === undefined) return;
								onChange((held) => held.filter((each) => each.id !== id));
								setFocus(
									[next, previous].flatMap((each) => (each ? [each.id] : [])),
								);
								const title = titled(card);
								const toastId: string = toast.add({
									title: t`Removed ${title}`,
									actionProps: {
										children: t`Undo`,
										onClick: () => {
											toast.close(toastId);
											onChange((held) =>
												held.some((each) => each.id === id)
													? [...held]
													: [...held.slice(0, at), removed, ...held.slice(at)],
											);
											setFocus([id]);
										},
									},
								});
							};
							if ("kind" in card) {
								const least =
									card.kind === "chart"
										? SMALLEST_CHART.rows
										: LEAST_ROWS[card.kind];
								const leastCols =
									card.kind === "table" || card.kind === "map"
										? TABLE_COLS
										: undefined;
								const title = titled(card);
								const grip = gripOf(card, title);
								const menuProps: ChartCardMenuProps = {
									title,
									...sizing(card, least),
									leastCols,
									onDuplicate: () =>
										onChange((held) => duplicateCard(held, id)),
									onRemove: remove,
									moved: card.kind !== "table" &&
										card.kind !== "unreadable" && (
											<>
												<CardMenuItem onClick={() => edit(id)}>
													{card.kind === "markdown" ? t`Edit` : t`Customise`}
												</CardMenuItem>
												<CardMenuSeparator />
											</>
										),
								};
								const menu = <ChartCardMenu {...menuProps} />;
								return (
									<div key={id} {...cellProps(card)}>
										<CardFrame
											{...frame(card)}
											broken={{
												card,
												title,
												handle: grip,
												menu,
												onEdit:
													card.kind === "metric" || card.kind === "table"
														? () => edit(id)
														: undefined,
											}}
										>
											{() => {
												if (editing !== undefined) return null;
												// A right-click on the card opens the same menu.
												const withMenu = (body: ReactNode) => (
													<CardContextMenu
														items={<ChartCardMenuItems {...menuProps} />}
														render={<div className="size-full">{body}</div>}
													/>
												);
												if (card.kind === "metric")
													return withMenu(
														<MetricCard
															network={network}
															card={card}
															label={title}
															actions={
																<>
																	{grip}
																	{menu}
																</>
															}
														/>,
													);
												if (card.kind === "markdown")
													return withMenu(
														<Suspense>
															<MarkdownCard
																card={card}
																name={title}
																actions={
																	<>
																		{grip}
																		{menu}
																	</>
																}
															/>
														</Suspense>,
													);
												if (card.kind === "map")
													return withMenu(
														<MapCard
															key={`${network.version_id}/${network.results_run_id}`}
															network={network}
															card={card}
															catalogue={catalogue}
															handle={grip}
															menu={menu}
															onEdit={(search) => edit(id, search)}
															solve={solve}
															docked
															onShowMeritOrder={(bus) =>
																onChange((held) =>
																	held.map((each) =>
																		each.kind === "merit" &&
																		(each.map ?? firstMap) === id
																			? {
																					...each,
																					added: each.added.includes(bus)
																						? each.added
																						: [...each.added, bus],
																					hidden: each.hidden.filter(
																						(hidden) => hidden !== bus,
																					),
																				}
																			: each,
																	),
																)
															}
														/>,
													);
												if (card.kind === "merit")
													return withMenu(
														<MeritCard
															key={`${network.version_id}/${network.results_run_id}`}
															network={network}
															card={card}
															mapId={firstMap}
															handle={grip}
															menu={menu}
															onChange={(change) => size(id, () => change)}
														/>,
													);
												if (card.kind === "unreadable")
													return withMenu(
														<PlaceholderCard
															label={title}
															handle={grip}
															menu={menu}
														/>,
													);
												if (card.kind !== "table") return null;
												return withMenu(
													<TableCard
														key={`${network.version_id}/${network.results_run_id}`}
														network={network}
														card={card}
														catalogue={catalogue}
														carriers={looks}
														handle={grip}
														menu={menu}
														onEdit={(search) => edit(id, search)}
														onChange={(next) =>
															onChange((held) =>
																held.map((each) =>
																	each.id === next.id ? next : each,
																),
															)
														}
													/>,
												);
											}}
										</CardFrame>
									</div>
								);
							}
							return (
								<div key={id} {...cellProps(card)}>
									<VisualisationTabChart
										key={`${network.version_id}/${network.results_run_id}/${id}`}
										frame={frame(card)}
										grip={gripOf(card, titled(card))}
										onEdit={(search) => edit(id, search)}
										covered={editing !== undefined}
										project={project}
										name={name}
										network={network}
										settings={card}
										unsolved={!drawable.includes(card)}
										carriers={looks}
										catalogue={catalogue}
										current={current}
										onChange={(change) =>
											onChange((held) =>
												updateChart(held, id, change, !current),
											)
										}
										onReset={() =>
											onChange((held) =>
												resetChart(held, id, presets, !current),
											)
										}
										onFitted={(rows, cols) => size(id, () => ({ rows, cols }))}
										actions={{
											...sizing(card, SMALLEST_CHART.rows),
											onDuplicate: () =>
												onChange((held) => duplicateCard(held, id)),
											onRemove: remove,
										}}
									/>
								</div>
							);
						})}
					</GridLayout>
				</div>
				{!moving && !resizing && (
					<AddCardBox
						heading={t`Add a card`}
						className="h-41"
						refused={refusedKinds}
						onPick={add}
					/>
				)}
			</div>
		</>,
	);
}

/** The dashed box that offers Add card: the empty dashboard, and after the last card. */
function AddCardBox({
	heading,
	className,
	refused,
	onPick,
	children,
}: {
	heading: string;
	className?: string;
	refused?: Partial<Record<CardContent["kind"], string>>;
	onPick: (kind: CardContent["kind"]) => void;
	children?: ReactNode;
}) {
	return (
		<div
			className={cn(
				"flex flex-col items-center justify-center gap-1.5 rounded-xl border border-border-strong border-dashed p-6",
				className,
			)}
		>
			<LayoutDashboardIcon
				aria-hidden
				strokeWidth={1.75}
				className="size-6 text-muted-foreground"
			/>
			<h2 className="mt-1.5 font-semibold text-base">{heading}</h2>
			{children}
			<AddCardMenu
				variant="default"
				kinds={KINDS}
				refused={refused}
				onPick={onPick}
			/>
		</div>
	);
}

const NEW_CARD = "new";
const KINDS: readonly CardContent["kind"][] = [
	"chart",
	"table",
	"metric",
	"markdown",
	"map",
	"merit",
];

const MarkdownCard = lazy(() =>
	import("@/features/visualisation/markdown-card").then(({ MarkdownCard }) => ({
		default: MarkdownCard,
	})),
);
const MarkdownCardEditor = lazy(() =>
	import("@/features/visualisation/markdown-card").then(
		({ MarkdownCardEditor }) => ({ default: MarkdownCardEditor }),
	),
);

// The fewest rows each kind of card takes; a chart's is SMALLEST_CHART's.
const LEAST_ROWS: Record<Exclude<Card["kind"], "chart">, number> = {
	metric: 2,
	markdown: 1,
	table: 4,
	map: 8,
	merit: 6,
	unreadable: 2,
};
// A table or a map is never narrower than half the grid.
const TABLE_COLS = 6;

const leastRowsOf = (card: Card | ChartSettings) =>
	!("kind" in card) || card.kind === "chart"
		? SMALLEST_CHART.rows
		: LEAST_ROWS[card.kind];

const leastColsOf = (card: Card | ChartSettings) =>
	"kind" in card && (card.kind === "table" || card.kind === "map")
		? TABLE_COLS
		: SMALLEST_CHART.cols;

/** A card resized takes the nearest of the six widths that fits beside its fixed edge. */
const widthSteps: LayoutConstraint = {
	name: "widthSteps",
	constrainSize: (item, w, h, handle, { cols }) => ({
		w: stepCols(
			w,
			item.minW ?? SMALLEST_CHART.cols,
			handle.includes("w") ? item.x + item.w : cols - item.x,
		),
		h,
	}),
};

// The grid's cards slide to each new place as react-grid-layout's own stylesheet does,
// which is not imported: these are its rules in this tree's tokens.
const GRID_MOTION = cn(
	"[&_.react-grid-layout]:relative [&_.react-grid-layout]:transition-all [&_.react-grid-layout]:duration-200",
	"[&_.react-grid-item]:transition-all [&_.react-grid-item]:duration-200 [&_.react-grid-item]:ease-out",
	"[&_.react-grid-item.resizing]:z-10 [&_.react-grid-item.resizing]:transition-none [&_.react-grid-placeholder.placeholder-resizing]:transition-none",
	"[&_.react-draggable-dragging]:z-30 [&_.react-draggable-dragging]:rounded-xl [&_.react-draggable-dragging]:shadow-float [&_.react-draggable-dragging]:transition-none",
	"[&_.react-grid-placeholder]:z-0 [&_.react-grid-placeholder]:rounded-xl [&_.react-grid-placeholder]:border-2 [&_.react-grid-placeholder]:border-brand [&_.react-grid-placeholder]:border-dashed [&_.react-grid-placeholder]:bg-brand/6 [&_.react-grid-placeholder]:duration-100",
	"motion-reduce:[&_.react-grid-item]:transition-none motion-reduce:[&_.react-grid-layout]:transition-none",
);

// How near the window's top or bottom, in pixels, a dragged card scrolls the page.
const EDGE = 60;

function VisualisationTabColumns({ width }: { width: number }) {
	const column = (width - 11 * CARD_GAP) / 12;
	return (
		<div
			aria-hidden
			data-grid-guides
			className="pointer-events-none absolute inset-0"
			style={{
				backgroundImage: `repeating-linear-gradient(to right, var(--color-brand-soft) 0 ${column}px, transparent ${column}px ${column + CARD_GAP}px)`,
			}}
		/>
	);
}

function VisualisationTabTitle({
	name,
	onRename,
}: {
	name: string;
	onRename: (name: string) => Promise<void>;
}) {
	const { t } = useLingui();
	const refusalId = useId();
	const [refusal, setRefusal] = useState<string>();
	return (
		<Editable
			value={name}
			onEditingChange={(next) => {
				if (!next) setRefusal(undefined);
			}}
			onCancel={() => setRefusal(undefined)}
			onSubmit={async (next) => {
				setRefusal(undefined);
				try {
					await onRename(next);
				} catch (error) {
					setRefusal(t`Another dashboard has this name`);
					throw error;
				}
			}}
			aria-label={t`Dashboard name`}
			className="relative -ms-2 font-semibold"
		>
			<OverflowTooltip
				text={name}
				render={<EditablePreview className="truncate whitespace-nowrap" />}
			/>
			<EditableInput
				maxLength={60}
				aria-invalid={refusal !== undefined}
				aria-describedby={refusal === undefined ? undefined : refusalId}
				className="h-9 min-w-24"
			/>
			{refusal !== undefined && (
				<p
					id={refusalId}
					role="alert"
					className="absolute start-0 top-full mt-1.5 rounded-md border border-border-strong bg-popover px-2 py-1 font-normal text-destructive text-xs whitespace-nowrap shadow-float"
				>
					{refusal}
				</p>
			)}
		</Editable>
	);
}

function VisualisationTabGrip({
	title,
	instructions,
	onKeyDown,
	onBlur,
}: {
	title: string;
	/** The id of the text that says how to move a card with the keyboard. */
	instructions: string;
	onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
	onBlur: () => void;
}) {
	const { t } = useLingui();
	return (
		<Button
			variant="ghost"
			size="icon-xs"
			data-drag-handle
			aria-label={t`Drag ${title}`}
			aria-roledescription={t`movable`}
			aria-describedby={instructions}
			onKeyDown={onKeyDown}
			onBlur={onBlur}
			className="-ms-1.5 cursor-grab text-muted-foreground active:cursor-grabbing"
		>
			<GripVerticalIcon />
		</Button>
	);
}

function VisualisationTabChart({
	frame,
	grip,
	onFitted,
	actions,
	covered,
	...props
}: Omit<ChartCardProps, "handle" | "menu" | "editor"> & {
	/** Under the editor, the card keeps its place and draws nothing. */
	covered: boolean;
	frame: Omit<CardFrameProps, "children" | "onFit" | "broken">;
	grip: ReactNode;
	onFitted: (rows: number, cols: ChartCardCols) => void;
	actions: Omit<ChartCardMenuProps, "title" | "onReset" | "moved" | "onFit">;
}) {
	const { i18n } = useLingui();
	const { id } = props.settings;
	const { presets } = props.catalogue;
	const title = titleOf(i18n, props.settings, {
		descriptions: [
			...props.catalogue.descriptions,
			...props.catalogue.referenced,
		],
		carriers: props.carriers,
		framework: props.network.framework,
		presets,
	});
	const fitRef = useRef<() => number | undefined>(undefined);
	const fit = () => {
		const rows = fitRef.current?.();
		if (rows !== undefined) onFitted(rows, props.settings.cols);
	};
	return (
		<CardFrame
			{...frame}
			onFit={fit}
			broken={{
				card: props.settings,
				title,
				handle: grip,
				menu: <ChartCardMenu title={title} {...actions} />,
				onEdit: props.onEdit,
			}}
		>
			{() =>
				!covered && (
					<ChartCard
						{...props}
						fitRef={fitRef}
						onFirstDraw={
							unfitted.has(id)
								? () => {
										unfitted.delete(id);
										const rows = fitRef.current?.();
										if (rows !== undefined)
											onFitted(
												rows,
												props.settings.x === "time" ? 12 : props.settings.cols,
											);
									}
								: undefined
						}
						handle={grip}
						menu={(onReset) => ({
							title,
							...actions,
							onFit: fit,
							onReset: canReset(props.settings, presets) ? onReset : undefined,
						})}
					/>
				)
			}
		</CardFrame>
	);
}
