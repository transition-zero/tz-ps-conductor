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
import { notFound } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import {
	ChartCard,
	type ChartCardProps,
} from "@/features/visualisation/chart-card";
import {
	ChartCardMenu,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
import { followedType } from "@/features/visualisation/filters";
import { RunSummary } from "@/features/visualisation/run-summary";
import {
	addChart,
	defaultsFor,
	duplicateChart,
	moveChart,
	removeChart,
	restoreDefaultCharts,
	updateChart,
	useChartList,
} from "@/features/visualisation/use-chart-lists";
import {
	availableCharts,
	canReset,
	carrierLooks,
	readableMeasures,
	titleOf,
} from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { GripVerticalIcon, InfoIcon, PlusIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export function VisualisationTab({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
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
			<VisualisationTabCharts network={network} current={version === undefined}>
				{network.results_run_id != null && (
					<RunSummary network={network} runId={network.results_run_id} />
				)}
				{unsaved && (
					<p className="flex items-center gap-2.5 rounded-lg border bg-brand-soft px-4 py-2 text-sm">
						<InfoIcon className="size-4 shrink-0 text-brand" />
						{t`Charts show the saved version, not your unsaved changes.`}
					</p>
				)}
			</VisualisationTabCharts>
		</div>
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
	children,
}: {
	network: Network;
	current: boolean;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const charts = useChartList(network);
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
	const holdsCarriers = charts.length > 0 && (counts.carriers ?? 0) > 0;
	const summaries = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: charts.length > 0,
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
		enabled: charts.length > 0,
	});
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: charts.length > 0,
	});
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
		...(solved ? [capabilities, measures] : []),
		...(holdsCarriers ? [carriers] : []),
	];
	const failed = refreshing ? [] : reads.filter((read) => read.isError);
	// A type whose description fails leaves out only the charts that read it, and a
	// referenced type's only its filter attributes; either shows the banner.
	const undescribed = [...descriptions, ...referenced].filter(
		(read) => read.isError,
	);
	const add = () => setAdded(addChart(network));
	const listActions = (
		<div className="flex flex-wrap items-center gap-2">
			<Button ref={addRef} variant="outline" onClick={add}>
				<PlusIcon />
				{t`Add chart`}
			</Button>
			{defaultsFor(framework).some(
				({ id }) => !charts.some((chart) => chart.id === id),
			) && (
				<Button
					variant="ghost"
					onClick={() => {
						const missing = defaultsFor(framework)
							.filter(({ id }) => !charts.some((chart) => chart.id === id))
							.map(({ id }) => id);
						restoreDefaultCharts(network);
						setFocus(missing);
					}}
				>
					{t`Restore default charts`}
				</Button>
			)}
		</div>
	);
	const page = (body?: ReactNode) => (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="font-semibold text-2xl">{t`Visualisation`}</h1>
				{listActions}
			</div>
			{children}
			{body}
		</>
	);
	if (charts.length === 0) return page();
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
	};
	const shown = availableCharts(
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
				).length - shown.length;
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
	if (shown.length === 0)
		return page(
			<>
				{describeFailed}
				{hiddenNotice}
			</>,
		);
	const order = shown.map(({ id }) => id);
	const total = i18n.number(shown.length);
	const said = (
		source: Draggable | null,
		at: number | undefined,
		say: (title: string, at: string) => string,
	) => {
		const settings = shown.find(({ id }) => id === source?.id);
		return settings && at !== undefined
			? say(
					titleOf(i18n, settings, {
						descriptions: [...catalogue.descriptions, ...catalogue.referenced],
						carriers: looks,
						framework,
					}),
					i18n.number(at + 1),
				)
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
						moveChart(network, from.id, to.id, order);
				}}
			>
				<div className="@container">
					<div className="grid grid-cols-1 gap-5 @3xl:grid-cols-2">
						{shown.map((settings, index) => {
							const previous = shown[index - 1];
							const next = shown[index + 1];
							return (
								<VisualisationTabChart
									key={`${network.version_id}/${network.results_run_id}/${settings.id}`}
									index={index}
									added={settings.id === added}
									onOpened={() => setAdded(undefined)}
									project={project}
									name={name}
									network={network}
									settings={settings}
									carriers={looks}
									catalogue={catalogue}
									current={current}
									actions={{
										width: settings.width,
										onWidth: (width) =>
											updateChart(network, settings.id, { width }),
										onMoveUp:
											previous &&
											(() =>
												moveChart(network, settings.id, previous.id, order)),
										onMoveDown:
											next &&
											(() => moveChart(network, settings.id, next.id, order)),
										onDuplicate: () => duplicateChart(network, settings.id),
										onRemove: () => {
											removeChart(network, settings.id);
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
	const { id, width } = props.settings;
	const title = titleOf(i18n, props.settings, {
		descriptions: [
			...props.catalogue.descriptions,
			...props.catalogue.referenced,
		],
		carriers: props.carriers,
		framework: props.network.framework,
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
			className={cn("min-w-0", width === "full" && "@3xl:col-span-2")}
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
						onReset={canReset(props.settings) ? onReset : undefined}
						moved={moved}
					/>
				)}
			/>
		</div>
	);
}
