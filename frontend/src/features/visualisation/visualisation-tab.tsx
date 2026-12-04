import { Accessibility, type Draggable } from "@dnd-kit/dom";
import {
	DragDropProvider,
	type DragEndEvent,
	type DragOverEvent,
	DragOverlay,
	type DragStartEvent,
} from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import { notFound, useLocation, useNavigate } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkViewPresetsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import {
	type CardSearch,
	cardLink,
	dashboardLink,
} from "@/features/shell/tab-links";
import { CardEditor } from "@/features/visualisation/card-editor";
import {
	CardFrame,
	type CardFrameProps,
} from "@/features/visualisation/card-frame";
import {
	blankChart,
	chartPresets,
	duplicateCard,
	moveCard,
	resetChart,
	settingsOf,
	updateChart,
} from "@/features/visualisation/cards";
import {
	ChartCard,
	ChartCardFill,
	type ChartCardProps,
} from "@/features/visualisation/chart-card";
import {
	ChartCardMenu,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
import { SMALLEST_CHART } from "@/features/visualisation/constants";
import { DashboardTabs } from "@/features/visualisation/dashboard-tabs";
import {
	type CardEditing,
	savedLink,
	sayGone,
} from "@/features/visualisation/dashboards";
import { followedType } from "@/features/visualisation/filters";
import { drawnCols, unfitted } from "@/features/visualisation/grid";
import type {
	Card,
	ChartCardCols,
	Dashboard,
} from "@/features/visualisation/model";
import { PlaceholderCard } from "@/features/visualisation/placeholder-card";
import { RunSummary } from "@/features/visualisation/run-summary";
import { useDashboards } from "@/features/visualisation/use-dashboards";
import {
	availableCharts,
	type ChartSettings,
	canReset,
	carrierLooks,
	readableMeasures,
	titleOf,
} from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
import { Button } from "@/ui/button";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";
import {
	GripVerticalIcon,
	InfoIcon,
	LayoutDashboardIcon,
	PlusIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export function VisualisationTab({
	project,
	name,
	version,
	dashboard,
	editing,
}: {
	project: string;
	name: string;
	version?: string;
	/** The id of the dashboard shown; left out where the dashboards could not be read. */
	dashboard?: string;
	/** The card open in its editor, over the dashboard. */
	editing?: CardEditing;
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
	onCover,
	children,
}: {
	network: Network;
	version?: string;
	dashboard?: string;
	editing?: CardEditing;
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
	} = useDashboards(project, name, network.framework);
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
				<h1 className="font-semibold text-2xl">{t`Visualisation`}</h1>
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
				onCover={onCover}
				saveState={saving ? t`Saving…` : unsaved ? t`Not saved` : t`Saved`}
				onChange={(change) => actions.change(shown.id, change)}
				onRename={(next) => actions.rename(shown.id, next)}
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
function VisualisationTabLeave({ onLeave }: { onLeave: () => void }) {
	useEffect(() => {
		onLeave();
	});
	return null;
}

interface Announcements {
	dragstart: (event: DragStartEvent) => string | undefined;
	dragover: (event: DragOverEvent) => string | undefined;
	dragend: (event: DragEndEvent) => string | undefined;
}

function VisualisationTabCharts({
	network,
	version,
	dashboard,
	editing,
	onCover,
	saveState,
	onChange,
	onRename,
	notice,
	children,
}: {
	network: Network;
	version?: string;
	dashboard: Dashboard;
	editing?: CardEditing;
	/** Told whether the editor is open over the dashboard. */
	onCover: (covered: boolean) => void;
	saveState: string;
	onChange: (change: (cards: readonly Card[]) => Card[]) => void;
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
	const closeEditor = () =>
		void navigate({
			...dashboardLink(project, name, version ?? null, dashboard.id),
			resetScroll: false,
		});
	const [panel, setPanel] = useState<HTMLElement | null>(null);
	const [editedType, setEditedType] = useState<string>();
	// Closing the editor gives the focus to the card's menu.
	const lastEdited = useRef<string>(undefined);
	useEffect(() => {
		if (editing) {
			lastEdited.current = editing.card;
			return;
		}
		const card = lastEdited.current;
		lastEdited.current = undefined;
		if (card)
			document
				.querySelector<HTMLElement>(
					`[data-chart-id="${CSS.escape(card)}"] [data-chart-menu]`,
				)
				?.focus();
	}, [editing]);
	// A card deleted, or one not a chart, has no editor to open.
	const editedGone =
		editing !== undefined &&
		!cards.some(({ id, kind }) => id === editing.card && kind === "chart");
	useEffect(() => {
		if (editedGone) closeEditor();
	});
	const [grid, setGrid] = useState<HTMLDivElement | null>(null);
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
	const lift = useRef<Element>(undefined);
	// dnd-kit builds its accessibility plugin once, so its callbacks read the list as it
	// is now through this ref.
	const announcements = useRef<Announcements>(undefined);
	const [accessibility] = useState(() =>
		Accessibility.configure({
			screenReaderInstructions: {
				draggable: t`To pick up a chart, press Space or Enter. Move it with the arrow keys, then press Space or Enter to drop it, or Escape to cancel.`,
			},
			announcements: {
				dragstart: (event: DragStartEvent) =>
					announcements.current?.dragstart(event),
				dragover: (event: DragOverEvent) =>
					announcements.current?.dragover(event),
				dragend: (event: DragEndEvent) => announcements.current?.dragend(event),
			},
		}),
	);
	useEffect(() => {
		if (focus === undefined) return;
		const target =
			focus
				.map((id) =>
					document.querySelector<HTMLElement>(
						`[data-chart-id="${id}"] [data-chart-menu]`,
					),
				)
				.find((menu) => menu !== null) ?? addRef.current;
		if (!target) return;
		target.focus();
		setFocus(undefined);
	});
	const solved = network.results_run_id != null;
	// A dashboard of cards this build does not draw needs nothing the charts read.
	const charted = charts.length > 0;
	const holdsCarriers = charted && (counts.carriers ?? 0) > 0;
	const summaries = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: charted,
	});
	const tokens = (summaries.data?.items ?? [])
		.filter(({ url_token }) => (counts[url_token] ?? 0) > 0)
		.map(({ url_token }) => url_token);
	const descriptions = useQueries({
		queries: tokens.map((token) =>
			getGetFrameworkComponentTypeQueryOptions(framework, token),
		),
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
		queries: followed.map((token) =>
			getGetFrameworkComponentTypeQueryOptions(framework, token),
		),
	});
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: charted,
	});
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: charted,
	});
	const presetCards = useQuery({
		...getListFrameworkViewPresetsQueryOptions(framework),
		enabled: charted,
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
		refreshing || !charted ? [] : reads.filter((read) => read.isError);
	// A type whose description fails leaves out only the charts that read it, a
	// referenced type's only its filter attributes, and on an unsolved version the
	// measures' only the charts that read one; each shows the banner.
	const undescribed = [
		...descriptions,
		...referenced,
		...(solved ? [] : results),
	].filter((read) => read.isError);
	const add = () => {
		const chart = blankChart();
		unfitted.add(chart.id);
		onChange((held) => [...held, chart]);
		edit(chart.id);
	};
	const page = (body?: ReactNode) => (
		<>
			<div className="flex items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-2 text-2xl">
					<h1 className="shrink-0 text-muted-foreground">{t`Visualisation`}</h1>
					<span aria-hidden className="shrink-0 text-muted-foreground">
						/
					</span>
					<VisualisationTabTitle name={dashboard.name} onRename={onRename} />
				</div>
				<Button
					ref={addRef}
					variant="outline"
					onClick={add}
					className="shrink-0 max-sm:px-2"
				>
					<PlusIcon />
					<span className="max-sm:sr-only">{t`Add chart`}</span>
				</Button>
			</div>
			{children}
			{notice}
			{body}
		</>
	);
	if (cards.length === 0)
		return page(
			<div className="flex h-75 flex-col items-center justify-center gap-1.5 rounded-lg border border-border-strong border-dashed">
				<LayoutDashboardIcon
					aria-hidden
					strokeWidth={1.75}
					className="size-6 text-muted-foreground"
				/>
				<h2 className="mt-1.5 font-semibold text-base">{t`No cards yet`}</h2>
				<p className="mb-2.5 text-muted-foreground text-sm">
					{t`Add a card to start this dashboard.`}
				</p>
				<Button onClick={add}>
					<PlusIcon />
					{t`Add chart`}
				</Button>
			</div>,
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
		charted &&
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
	const shown = cards.flatMap((card): (ChartSettings | Card)[] => {
		if (card.kind !== "chart") return [card];
		const settings = settingsOf(card);
		return drawn.includes(settings) ? [settings] : [];
	});
	if (shown.length === 0) return page(describeFailed);
	const order = shown.map(({ id }) => id);
	const total = i18n.number(shown.length);
	const words = {
		descriptions: [...catalogue.descriptions, ...catalogue.referenced],
		carriers: looks,
		framework,
		presets,
	};
	const titled = (card: ChartSettings | Card) =>
		"kind" in card ? placeholderLabel(card) : titleOf(i18n, card, words);
	const said = (
		source: Draggable | null,
		at: number | undefined,
		say: (title: string, at: string) => string,
	) => {
		const card = shown.find(({ id }) => id === source?.id);
		return card && at !== undefined
			? say(titled(card), i18n.number(at + 1))
			: undefined;
	};
	announcements.current = {
		dragstart: ({ operation: { source } }) =>
			said(
				source,
				isSortable(source) ? source.index : undefined,
				(title, at) => t`Picked up ${title}, at position ${at} of ${total}.`,
			),
		// Over itself, at the start or after the list re-sorts, says nothing new.
		dragover: ({ operation: { source, target } }) =>
			target?.id === source?.id
				? undefined
				: said(
						source,
						isSortable(target) ? target.index : undefined,
						(title, at) => t`${title} is at position ${at} of ${total}.`,
					),
		dragend: ({ operation: { source }, canceled }) =>
			canceled
				? said(
						source,
						isSortable(source) ? source.initialIndex : undefined,
						(title, at) =>
							t`${title} was put back at position ${at} of ${total}.`,
					)
				: said(
						source,
						isSortable(source) ? source.index : undefined,
						(title, at) => t`${title} dropped at position ${at} of ${total}.`,
					),
	};
	const size = (id: string, change: (card: Card) => Partial<Card>) =>
		onChange((held) =>
			held.map((card) =>
				card.id === id ? ({ ...card, ...change(card) } as Card) : card,
			),
		);
	const frame = (card: Card | ChartSettings, index: number) => ({
		id: card.id,
		index,
		cols: card.cols,
		rows: card.rows,
		drawn: drawnCols(card.cols, gridWidth || Number.POSITIVE_INFINITY),
		grid: () => grid,
		onResize: (cols: ChartCardCols, rows: number) =>
			size(card.id, () => ({ cols, rows })),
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
	const edited =
		editing &&
		shown.find(
			(card): card is ChartSettings =>
				!("kind" in card) && card.id === editing.card,
		);
	const editor = editing && edited && (
		<>
			<VisualisationTabCover onCover={onCover} />
			{createPortal(
				<CardEditor
					project={project}
					name={name}
					dashboardName={dashboard.name}
					heading={[editedType, titled(edited)].filter(Boolean).join(" · ")}
					saveState={saveState}
					panelHidden={editing.panel === "hidden"}
					onShowPanel={() =>
						edit(edited.id, editing.tab && { tab: editing.tab })
					}
					onClose={closeEditor}
					panel={setPanel}
					card={
						<ChartCardFill
							key={edited.id}
							project={project}
							name={name}
							network={network}
							settings={edited}
							unsolved={!drawable.includes(edited)}
							carriers={looks}
							catalogue={catalogue}
							current={current}
							onChange={(change) =>
								onChange((held) =>
									updateChart(held, edited.id, change, !current),
								)
							}
							onReset={() =>
								onChange((held) =>
									resetChart(held, edited.id, presets, !current),
								)
							}
							editor={{
								panel: editing.panel === "hidden" ? null : panel,
								tab: editing.tab ?? "chart",
								onTab: (tab) =>
									edit(edited.id, tab === "filters" ? { tab } : {}, true),
								onType: setEditedType,
								onHide: () =>
									edit(edited.id, {
										...(editing.tab && { tab: editing.tab }),
										panel: "hidden",
									}),
							}}
						/>
					}
				/>,
				document.body,
			)}
		</>
	);
	return page(
		<>
			{describeFailed}
			{editor}
			{editing && !edited && <VisualisationTabLeave onLeave={closeEditor} />}
			<DragDropProvider
				plugins={(defaults) => [...defaults, accessibility]}
				// Copied before the card draws itself as a drop slot.
				onBeforeDragStart={({ operation: { source } }) => {
					const drawn = source?.element?.firstElementChild;
					lift.current = drawn ? frozenCopy(drawn) : undefined;
				}}
				onDragEnd={({ operation: { source }, canceled }) => {
					if (canceled || !isSortable(source)) return;
					const from = shown[source.initialIndex];
					const to = shown[source.index];
					if (from && to && from !== to)
						onChange((held) => moveCard(held, from.id, to.id, order));
				}}
			>
				<div
					ref={setGrid}
					data-dashboard-grid
					className="relative grid auto-rows-11 grid-cols-12 gap-4"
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
						if ("kind" in card)
							return (
								<CardFrame
									key={id}
									{...frame(card, index)}
									leastRows={PLACEHOLDER_ROWS}
								>
									{(handleRef) =>
										editing === undefined && (
											<PlaceholderCard
												label={placeholderLabel(card)}
												handle={
													<VisualisationTabGrip
														handleRef={handleRef}
														title={placeholderLabel(card)}
													/>
												}
												menu={
													<ChartCardMenu
														title={placeholderLabel(card)}
														{...sizing(card, PLACEHOLDER_ROWS)}
														onRemove={remove}
													/>
												}
											/>
										)
									}
								</CardFrame>
							);
						return (
							<VisualisationTabChart
								key={`${network.version_id}/${network.results_run_id}/${id}`}
								frame={frame(card, index)}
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
									onChange((held) => updateChart(held, id, change, !current))
								}
								onReset={() =>
									onChange((held) => resetChart(held, id, presets, !current))
								}
								onFitted={(rows, cols) => size(id, () => ({ rows, cols }))}
								actions={{
									...sizing(card, SMALLEST_CHART.rows),
									onDuplicate: () =>
										onChange((held) => duplicateCard(held, id)),
									onRemove: remove,
								}}
							/>
						);
					})}
				</div>
				<DragOverlay>
					{(source) => {
						const box = source.element?.getBoundingClientRect();
						return (
							lift.current && (
								<VisualisationTabLift
									copy={lift.current}
									width={box?.width}
									height={box?.height}
								/>
							)
						);
					}}
				</DragOverlay>
			</DragDropProvider>
		</>,
	);
}

const placeholderLabel = (card: Card) =>
	card.kind === "metric"
		? card.label
		: card.kind === "text"
			? card.heading
			: card.kind === "table"
				? (card.title ?? "")
				: card.kind === "unreadable"
					? card.label
					: "";

// A placeholder is as short as a metric card, the smallest the default holds.
const PLACEHOLDER_ROWS = 2;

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
				render={
					<EditablePreview
						aria-label={t`Rename dashboard`}
						className="truncate whitespace-nowrap"
					/>
				}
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

/** A copy of a card as drawn: no React, so a drag starts without drawing or querying it again. */
function frozenCopy(drawn: Element) {
	const copy = drawn.cloneNode(true) as Element;
	for (const handle of copy.querySelectorAll("[data-resize]")) handle.remove();
	const canvases = copy.querySelectorAll("canvas");
	drawn.querySelectorAll("canvas").forEach((canvas, index) => {
		canvases[index]?.getContext("2d")?.drawImage(canvas, 0, 0);
	});
	return copy;
}

function VisualisationTabLift({
	copy,
	width,
	height,
}: {
	copy: Element;
	width?: number;
	height?: number;
}) {
	const hold = useCallback(
		(node: HTMLDivElement | null) => node?.replaceChildren(copy),
		[copy],
	);
	return (
		<div
			ref={hold}
			data-card-lift
			inert
			aria-hidden
			className="pointer-events-none rounded-lg shadow-float"
			style={{ width, height }}
		/>
	);
}

function VisualisationTabGrip({
	handleRef,
	title,
}: {
	handleRef: Ref<HTMLElement>;
	title: string;
}) {
	const { t } = useLingui();
	return (
		<Button
			ref={handleRef as Ref<HTMLButtonElement>}
			variant="ghost"
			size="icon-xs"
			aria-label={t`Drag ${title}`}
			aria-roledescription={t`sortable`}
			className="-ms-1.5 cursor-grab text-muted-foreground"
		>
			<GripVerticalIcon />
		</Button>
	);
}

function VisualisationTabChart({
	frame,
	onFitted,
	actions,
	covered,
	...props
}: Omit<ChartCardProps, "handle" | "menu" | "editor"> & {
	/** Under the editor, the card keeps its place and draws nothing. */
	covered: boolean;
	frame: Omit<CardFrameProps, "children" | "leastRows">;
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
		<CardFrame {...frame} leastRows={SMALLEST_CHART.rows} onFit={fit}>
			{(handleRef) =>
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
						handle={
							<VisualisationTabGrip handleRef={handleRef} title={title} />
						}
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
