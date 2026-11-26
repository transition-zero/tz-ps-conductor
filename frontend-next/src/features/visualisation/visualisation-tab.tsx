import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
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
import { useEffect, useMemo, useRef, useState } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import {
	ChartCard,
	type ChartCardProps,
} from "@/features/visualisation/chart-card";
import {
	ChartCardMenu,
	type ChartCardMenuProps,
} from "@/features/visualisation/chart-card-menu";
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
	carrierLooks,
	isCustomised,
	titleOf,
} from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { GripVerticalIcon, PlusIcon } from "@/ui/icons";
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
	if (isApiNotFound(error)) throw notFound();
	if (network === undefined) {
		if (error) throw error;
		return null;
	}
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			<h1 className="font-semibold text-2xl">{t`Visualisation`}</h1>
			<VisualisationTabCharts network={network} />
		</div>
	);
}

function VisualisationTabCharts({ network }: { network: Network }) {
	const { t } = useLingui();
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const charts = useChartList(network);
	const [added, setAdded] = useState<string>();
	const solved = network.results_run_id != null;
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
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: charts.length > 0 && solved,
	});
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: charts.length > 0 && solved,
	});
	const carriers = useQuery({
		...getListComponentsQueryOptions(
			project,
			name,
			"carriers",
			network.version_id == null ? undefined : { version: network.version_id },
		),
		enabled: (counts.carriers ?? 0) > 0,
	});
	const looks = useMemo(
		() => carrierLooks(carriers.data?.items ?? []),
		[carriers.data],
	);

	const reads = [
		summaries,
		...descriptions,
		...(solved ? [capabilities, measures] : []),
		...((counts.carriers ?? 0) > 0 ? [carriers] : []),
	];
	const failed = reads.filter((read) => read.isError);
	const add = () => setAdded(addChart(network));
	const empty = (
		<div className="flex flex-wrap items-center gap-2">
			<Button variant="outline" onClick={add}>
				<PlusIcon />
				{t`Add chart`}
			</Button>
			{defaultsFor(framework).length > 0 && (
				<Button variant="ghost" onClick={() => restoreDefaultCharts(network)}>
					{t`Restore default charts`}
				</Button>
			)}
		</div>
	);
	if (charts.length === 0) return empty;
	if (failed.length > 0)
		return (
			<ReadFailed
				error={failed[0]?.error}
				onRetry={() => {
					for (const read of failed) void read.refetch();
				}}
			/>
		);
	if (reads.some((read) => read.data === undefined))
		return (
			<div role="status" aria-label={t`Loading charts`}>
				<Skeleton className="h-96 w-full rounded-xl bg-foreground/8" />
			</div>
		);

	const described = descriptions.flatMap((description) =>
		description.data ? [description.data] : [],
	);
	const kept =
		(capabilities.data?.run_measures.is_available && measures.data?.measures) ||
		[];
	const catalogue = {
		types: (summaries.data?.items ?? []).filter(
			({ url_token }) => (counts[url_token] ?? 0) > 0,
		),
		descriptions: described,
		measures: kept,
	};
	const shown = availableCharts(
		charts,
		solved,
		described,
		[...kept, ...(measures.data?.built_ins ?? [])].map(
			(measure) => measure.name,
		),
	);
	const typeOf = (componentType: string) => {
		const summary = summaries.data?.items.find(
			(each) => each.component_type === componentType,
		);
		return (
			summary && { token: summary.url_token, glyph: summary.display.glyph }
		);
	};
	if (shown.length === 0) return empty;
	return (
		<>
			<DragDropProvider
				onDragEnd={({ operation: { source }, canceled }) => {
					if (canceled || !isSortable(source)) return;
					const from = shown[source.initialIndex];
					const to = shown[source.index];
					if (from && to && from !== to) moveChart(network, from.id, to.id);
				}}
			>
				<div className="@container">
					<div className="grid grid-cols-1 gap-5 @3xl:grid-cols-2">
						{shown.map((settings, index) => {
							const previous = shown[index - 1];
							const next = shown[index + 1];
							return (
								<VisualisationTabChart
									key={`${network.version_id}/${settings.id}`}
									index={index}
									added={settings.id === added}
									project={project}
									name={name}
									network={network}
									settings={settings}
									componentType={typeOf(settings.componentType)}
									carriers={looks}
									catalogue={catalogue}
									actions={{
										width: settings.width,
										onWidth: (width) =>
											updateChart(network, settings.id, { width }),
										onMoveUp:
											previous &&
											(() => moveChart(network, settings.id, previous.id)),
										onMoveDown:
											next && (() => moveChart(network, settings.id, next.id)),
										onDuplicate: () => duplicateChart(network, settings.id),
										onRemove: () => removeChart(network, settings.id),
									}}
								/>
							);
						})}
					</div>
				</div>
			</DragDropProvider>
			<div>
				<Button variant="outline" onClick={add}>
					<PlusIcon />
					{t`Add chart`}
				</Button>
			</div>
		</>
	);
}

function VisualisationTabChart({
	index,
	added,
	actions,
	...props
}: Omit<ChartCardProps, "handle" | "menu" | "customising"> & {
	index: number;
	added: boolean;
	actions: Omit<ChartCardMenuProps, "title" | "onReset">;
}) {
	const { t, i18n } = useLingui();
	const { id, width } = props.settings;
	const title = titleOf(i18n, props.settings);
	const element = useRef<HTMLDivElement | null>(null);
	const { ref, handleRef } = useSortable({ id, index });
	useEffect(() => {
		if (added) element.current?.scrollIntoView({ block: "nearest" });
	}, [added]);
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
				customising={added}
				handle={
					<Button
						ref={handleRef}
						variant="ghost"
						size="icon-xs"
						aria-label={t`Drag ${title}`}
						className="-ms-1.5 cursor-grab text-muted-foreground"
					>
						<GripVerticalIcon />
					</Button>
				}
				menu={(onReset) => (
					<ChartCardMenu
						title={title}
						{...actions}
						onReset={isCustomised(props.settings) ? onReset : undefined}
					/>
				)}
			/>
		</div>
	);
}
