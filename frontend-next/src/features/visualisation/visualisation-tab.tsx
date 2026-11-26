import { useLingui } from "@lingui/react/macro";
import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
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
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { ChartCard } from "@/features/visualisation/chart-card";
import { useChartList } from "@/features/visualisation/use-chart-lists";
import { availableCharts, carrierLooks } from "@/features/visualisation/utils";
import { isApiNotFound } from "@/lib/errors";
import { Skeleton } from "@/ui/skeleton";

const withData = <T,>(results: UseQueryResult<T>[]) => ({
	results,
	data: results.flatMap((result) =>
		result.data === undefined ? [] : [result.data],
	),
});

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
		combine: withData,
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
	// Customise's Value list needs the same items while it is open.
	const catalogue = useMemo(() => {
		const kept =
			(capabilities.data?.run_measures.is_available &&
				measures.data?.measures) ||
			[];
		return {
			types: (summaries.data?.items ?? []).filter(
				({ url_token }) => (network.component_counts?.[url_token] ?? 0) > 0,
			),
			descriptions: descriptions.data,
			measures: [...kept, ...(measures.data?.built_ins ?? [])],
		};
	}, [
		summaries.data,
		network.component_counts,
		descriptions.data,
		capabilities.data,
		measures.data,
	]);

	const reads = [
		summaries,
		...descriptions.results,
		...(solved ? [capabilities, measures] : []),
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

	const shown = availableCharts(
		charts,
		solved,
		catalogue.descriptions,
		catalogue.measures.map((measure) => measure.name),
	);
	const typeOf = (componentType: string) => {
		const summary = summaries.data?.items.find(
			(each) => each.component_type === componentType,
		);
		return (
			summary && { token: summary.url_token, glyph: summary.display.glyph }
		);
	};
	return shown.map((settings) => (
		<ChartCard
			key={`${network.version_id}/${settings.id}`}
			project={project}
			name={name}
			network={network}
			settings={settings}
			componentType={typeOf(settings.componentType)}
			carriers={looks}
			catalogue={catalogue}
		/>
	));
}
