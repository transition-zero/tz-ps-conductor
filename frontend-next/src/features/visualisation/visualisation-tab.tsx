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
import { useMemo } from "react";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { ChartCard } from "@/features/visualisation/chart-card";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import { RunSummary } from "@/features/visualisation/run-summary";
import { useRefreshRetired } from "@/features/visualisation/use-refresh-retired";
import {
	availableCharts,
	type ChartSettings,
	carrierLooks,
} from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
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
			<h1 className="font-semibold text-2xl">{t`Visualisation`}</h1>
			{network.results_run_id != null && <RunSummary network={network} />}
			{unsaved && (
				<p className="rounded-lg border bg-card px-4 py-2.5 text-foreground-secondary text-sm">
					{t`Charts show the saved version, not your unsaved changes.`}
				</p>
			)}
			<VisualisationTabCharts
				network={network}
				current={version === undefined}
			/>
		</div>
	);
}

function VisualisationTabCharts({
	network,
	current,
}: {
	network: Network;
	current: boolean;
}) {
	const { t } = useLingui();
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const charts: readonly ChartSettings[] =
		framework.toLowerCase() === "pypsa" ? DEFAULT_CHARTS : [];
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
		enabled: (counts.carriers ?? 0) > 0,
	});
	useRefreshRetired(project, name, current, carriers.error);
	const looks = useMemo(
		() => carrierLooks(carriers.data?.items ?? []),
		[carriers.data],
	);

	const reads = [
		summaries,
		...descriptions,
		capabilities,
		measures,
		...((counts.carriers ?? 0) > 0 ? [carriers] : []),
	];
	const failed = reads.filter((read) => read.isError);
	if (charts.length === 0) return null;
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

	const held = descriptions.flatMap((description) =>
		description.data ? [description.data] : [],
	);
	const measureNames = [
		...((capabilities.data?.run_measures.is_available &&
			measures.data?.measures) ||
			[]),
		...(measures.data?.built_ins ?? []),
	].map((measure) => measure.name);
	const shown = availableCharts(charts, solved, held, measureNames);
	const hidden = solved
		? 0
		: availableCharts(charts, true, held, measureNames).length - shown.length;
	const typeOf = (componentType: string) => {
		const summary = summaries.data?.items.find(
			(each) => each.component_type === componentType,
		);
		return (
			summary && { token: summary.url_token, glyph: summary.display.glyph }
		);
	};
	return (
		<>
			{shown.map((settings) => (
				<ChartCard
					key={`${network.version_id}/${settings.id}`}
					project={project}
					name={name}
					network={network}
					settings={settings}
					componentType={typeOf(settings.componentType)}
					carriers={looks}
					current={current}
				/>
			))}
			{hidden > 0 && (
				<p className="text-muted-foreground text-sm">
					{plural(hidden, {
						one: "# result chart is hidden until this version is solved",
						other: "# result charts are hidden until this version is solved",
					})}
				</p>
			)}
		</>
	);
}
