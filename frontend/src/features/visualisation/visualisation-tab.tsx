import { Accessibility, type Draggable } from "@dnd-kit/dom";
import {
	DragDropProvider,
	type DragEndEvent,
	type DragOverEvent,
	type DragStartEvent,
} from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import { notFound, useNavigate } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	Card,
	Dashboard,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkCardPresetsQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { dashboardLink } from "@/features/shell/tab-links";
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
	type ChartCardProps,
} from "@/features/visualisation/chart-card";
import {
	ChartCardMenu,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
import { DashboardTabs } from "@/features/visualisation/dashboard-tabs";
import { sayGone } from "@/features/visualisation/dashboards";
import { followedType } from "@/features/visualisation/filters";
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
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	GripVerticalIcon,
	InfoIcon,
	LayoutDashboardIcon,
	PlusIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export function VisualisationTab({
	project,
	name,
	version,
	dashboard,
}: {
	project: string;
	name: string;
	version?: string;
	/** The id of the dashboard shown; left out where the dashboards could not be read. */
	dashboard?: string;
}) {
	const { t } = useLingui();
	const { data: network, error } = useQuery(
		networkOverviewQueryOptions(project, name, version),
	);
	const unsaved =
		changeCount(useDraftRecord(project, name, version === undefined)) > 0;
	if (isApiNotFound(error)) throw notFound();
	if (network === undefined) {
		if (error) throw error;
		return null;
	}
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			<VisualisationTabDashboards
				network={network}
				version={version}
				dashboard={dashboard}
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
	children,
}: {
	network: Network;
	version?: string;
	dashboard?: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const { project, name } = network;
	const { dashboards, error, refetch, actions, conflicts, saving, unsaved } =
		useDashboards(project, name);
	const shown = dashboards?.find(({ id }) => id === dashboard);
	const first = dashboards?.[0]?.id;
	// A dashboard deleted elsewhere, or the dashboards read after the tab opened without one.
	useEffect(() => {
		if (first === undefined || shown !== undefined) return;
		if (dashboard !== undefined) sayGone();
		void navigate({
			...dashboardLink(project, name, version ?? null, first),
			replace: true,
		});
	}, [first, shown, dashboard, navigate, project, name, version]);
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
				// A card's focus and scroll belong to its dashboard.
				key={shown.id}
				network={network}
				current={version === undefined}
				dashboard={shown}
				onChange={(change) => actions.change(shown.id, change)}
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
				dashboards={dashboards}
				active={shown.id}
				actions={actions}
				state={saving ? "saving" : unsaved ? "unsaved" : "saved"}
			/>
		</>
	);
}

interface Announcements {
	dragstart: (event: DragStartEvent) => string | undefined;
	dragover: (event: DragOverEvent) => string | undefined;
	dragend: (event: DragEndEvent) => string | undefined;
}

function VisualisationTabCharts({
	network,
	current,
	dashboard,
	onChange,
	notice,
	children,
}: {
	network: Network;
	current: boolean;
	dashboard: Dashboard;
	onChange: (change: (cards: readonly Card[]) => Card[]) => void;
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
	const [added, setAdded] = useState<string>();
	// The cards, first match first, whose ⋯ menu takes focus once one mounts; with none
	// showing, Add chart takes it.
	const [focus, setFocus] = useState<readonly string[]>();
	const addRef = useRef<HTMLButtonElement>(null);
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
	const holdsCarriers = cards.length > 0 && (counts.carriers ?? 0) > 0;
	const summaries = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: cards.length > 0,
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
		enabled: cards.length > 0,
	});
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: cards.length > 0,
	});
	const presetCards = useQuery({
		...getListFrameworkCardPresetsQueryOptions(framework),
		enabled: cards.length > 0,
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

	const reads = [
		summaries,
		presetCards,
		...(solved ? [capabilities, measures] : []),
		...(holdsCarriers ? [carriers] : []),
	];
	const failed = refreshing ? [] : reads.filter((read) => read.isError);
	// A type whose description fails leaves out only the charts that read it, and a
	// referenced type's only its filter attributes; either shows the banner.
	const undescribed = [...descriptions, ...referenced].filter(
		(read) => read.isError,
	);
	const add = () => {
		const chart = blankChart();
		onChange((held) => [...held, chart]);
		setAdded(chart.id);
	};
	const page = (body?: ReactNode) => (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="font-semibold text-2xl">{t`Visualisation`}</h1>
				<Button ref={addRef} variant="outline" onClick={add}>
					<PlusIcon />
					{t`Add chart`}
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
		reads.some((read) => read.data === undefined) ||
		descriptions.some((read) => read.data === undefined && !read.isError)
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
	const drawn = availableCharts(
		charts,
		solved,
		catalogue.descriptions,
		catalogue.measures.map((measure) => measure.name),
	);
	// Only the count waits on these reads, so a slow or failed one holds up no chart.
	const hidden =
		solved || !capabilities.data || !measures.data
			? 0
			: availableCharts(
					charts,
					true,
					catalogue.descriptions,
					catalogue.measures.map((measure) => measure.name),
				).length - drawn.length;
	const hiddenNotice = hidden > 0 && (
		<p className="text-muted-foreground text-sm">
			{plural(hidden, {
				one: "# result chart is hidden until this version is solved",
				other: "# result charts are hidden until this version is solved",
			})}
		</p>
	);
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
	if (shown.length === 0)
		return page(
			<>
				{describeFailed}
				{hiddenNotice}
			</>,
		);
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
	return page(
		<>
			{describeFailed}
			<DragDropProvider
				plugins={(defaults) => [...defaults, accessibility]}
				onDragEnd={({ operation: { source }, canceled }) => {
					if (canceled || !isSortable(source)) return;
					const from = shown[source.initialIndex];
					const to = shown[source.index];
					if (from && to && from !== to)
						onChange((held) => moveCard(held, from.id, to.id, order));
				}}
			>
				<div className="@container">
					<div className="grid grid-cols-1 gap-5 @3xl:grid-cols-2">
						{shown.map((settings, index) => {
							const previous = shown[index - 1];
							const next = shown[index + 1];
							const { id } = settings;
							if ("kind" in settings)
								return (
									<VisualisationTabCard
										key={id}
										id={id}
										index={index}
										wide={settings.cols === 12}
									>
										<PlaceholderCard label={placeholderLabel(settings)} />
									</VisualisationTabCard>
								);
							return (
								<VisualisationTabChart
									key={`${network.version_id}/${network.results_run_id}/${id}`}
									index={index}
									added={id === added}
									onOpened={() => setAdded(undefined)}
									project={project}
									name={name}
									network={network}
									settings={settings}
									carriers={looks}
									catalogue={catalogue}
									current={current}
									onChange={(change) =>
										onChange((held) => updateChart(held, id, change, !current))
									}
									onReset={() =>
										onChange((held) => resetChart(held, id, presets, !current))
									}
									actions={{
										width: settings.cols === 12 ? "full" : "half",
										onWidth: (width) =>
											onChange((held) =>
												updateChart(held, id, {
													cols: width === "full" ? 12 : 6,
												}),
											),
										onMoveUp:
											previous &&
											(() =>
												onChange((held) =>
													moveCard(held, id, previous.id, order),
												)),
										onMoveDown:
											next &&
											(() =>
												onChange((held) => moveCard(held, id, next.id, order))),
										onDuplicate: () =>
											onChange((held) => duplicateCard(held, id)),
										onRemove: () => {
											onChange((held) => held.filter((card) => card.id !== id));
											setFocus(
												[next, previous].flatMap((card) =>
													card ? [card.id] : [],
												),
											);
										},
									}}
								/>
							);
						})}
					</div>
				</div>
			</DragDropProvider>
			{hiddenNotice}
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
				: "";

function VisualisationTabCard({
	id,
	index,
	wide,
	children,
}: {
	id: string;
	index: number;
	wide: boolean;
	children: ReactNode;
}) {
	const { ref } = useSortable({ id, index });
	return (
		<div
			ref={ref}
			data-chart-id={id}
			className={cn("min-w-0", wide && "@3xl:col-span-2")}
		>
			{children}
		</div>
	);
}

function VisualisationTabChart({
	index,
	added,
	onOpened,
	actions,
	...props
}: Omit<ChartCardProps, "handle" | "menu" | "defaultOpen"> & {
	index: number;
	added: boolean;
	onOpened: () => void;
	actions: Omit<ChartCardMenuProps, "title" | "onReset" | "moved">;
}) {
	const { t, i18n } = useLingui();
	const { id, cols } = props.settings;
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
	const element = useRef<HTMLDivElement | null>(null);
	const { ref, handleRef } = useSortable({ id, index });
	useEffect(() => {
		if (!added) return;
		element.current?.scrollIntoView({ behavior: "smooth", block: "center" });
		onOpened();
	}, [added, onOpened]);
	return (
		<div
			ref={(node) => {
				element.current = node;
				ref(node);
			}}
			data-chart-id={id}
			className={cn("min-w-0", cols === 12 && "@3xl:col-span-2")}
		>
			<ChartCard
				{...props}
				defaultOpen={added}
				handle={
					<Button
						ref={handleRef}
						variant="ghost"
						size="icon-xs"
						aria-label={t`Drag ${title}`}
						aria-roledescription={t`sortable`}
						className="-ms-1.5 cursor-grab text-muted-foreground"
					>
						<GripVerticalIcon />
					</Button>
				}
				menu={(onReset, moved) => (
					<ChartCardMenu
						title={title}
						{...actions}
						onReset={canReset(props.settings, presets) ? onReset : undefined}
						moved={moved}
					/>
				)}
			/>
		</div>
	);
}
