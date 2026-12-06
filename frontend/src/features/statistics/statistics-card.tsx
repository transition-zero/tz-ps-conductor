import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useRef, useState } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { statisticsLink } from "@/features/shell/tab-links";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { BuiltInTable } from "@/features/statistics/built-in-table";
import { CustomStatisticsSummary } from "@/features/statistics/custom-statistics-summary";
import { ResultsExpired } from "@/features/statistics/results-expired";
import {
	BY_COMPONENT_TYPE,
	cardGroupings,
	grouping,
	groupKeys,
	isResultsExpired,
	keyLabel,
	measureLabel,
	measuresQueryOptions,
} from "@/features/statistics/utils";
import { Button } from "@/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight, Download } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

export interface StatisticsCardProps {
	network: Network;
	// An earlier version, read only; the current one when undefined.
	version?: string;
}

export function StatisticsCard({ network, version }: StatisticsCardProps) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const earlier = version !== undefined;
	const runId = network.results_run_id ?? undefined;
	const saved = network.derived_values ?? [];
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const available = runId !== undefined && runMeasures?.is_available === true;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
		enabled: available,
	});
	const [asked, setAsked] = useState<string>();
	const measureKeys = vocabulary.data?.measure_keys;
	const shown =
		measureKeys === undefined ? undefined : grouping(measureKeys, asked);
	const measures = useQuery({
		...measuresQueryOptions(runId ?? "", {
			group_by: groupKeys(shown ?? BY_COMPONENT_TYPE),
			filters: {},
		}),
		enabled: available && shown !== undefined,
		placeholderData: keepPreviousData,
	});
	const solve = useQuery({
		...getGetRunQueryOptions(runId ?? ""),
		enabled: available && !earlier,
	});
	const versions = useNetworkVersions(project, name);
	const readOnly = useReadOnlyVersion();
	const grid = useRef<DataGridHandle>(null);

	const expired = isResultsExpired(measures.error);
	const updating = measures.isPlaceholderData;
	const link =
		shown === undefined
			? undefined
			: statisticsLink(project, name, version ?? null, shown);
	const fileVersion =
		earlier && readOnly !== null ? `-v${readOnly.version_number}` : "";

	let subtitle: string | null = null;
	if (earlier) {
		if (readOnly !== null)
			subtitle = t`v${i18n.number(readOnly.version_number)} · read only`;
	} else if (shown !== undefined && solve.data !== undefined) {
		const at = solve.data.finished_at ?? solve.data.started_at;
		const number = versions.data?.items.find(
			(each) => each.version_id === solve.data?.output_version_id,
		)?.version_number;
		subtitle = [
			number === undefined
				? t`From the solve`
				: t`From the solve of v${i18n.number(number)}`,
			...(at
				? [i18n.date(at, { dateStyle: "medium", timeStyle: "short" })]
				: []),
		].join(" · ");
	}

	const skeleton = (
		<div
			role="status"
			aria-label={t`Loading statistics`}
			className="flex flex-col gap-2.5 px-3.5 py-3"
		>
			<Skeleton className="h-3 w-full bg-foreground/8" />
			<Skeleton className="h-3 w-11/12 bg-foreground/8" />
			<Skeleton className="h-3 w-full bg-foreground/8" />
			<Skeleton className="h-3 w-2/3 bg-foreground/8" />
		</div>
	);
	const failed = (error: unknown, retry: () => void) => (
		<CardContent>
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={error}
				onRetry={retry}
			/>
		</CardContent>
	);

	if (runId === undefined)
		return (
			<CardShell subtitle={subtitle}>
				<CardContent className="flex flex-col gap-1.5">
					<p>
						{earlier
							? t`No solve wrote this version's results.`
							: t`This version has no solve yet. Its statistics show once it is solved.`}
					</p>
					{!earlier && saved.length > 0 && (
						<p className="text-foreground-secondary text-sm">
							{t`${plural(saved.length, {
								one: "# custom statistic is waiting for a solve",
								other: "# custom statistics are waiting for a solve",
							})}`}
						</p>
					)}
				</CardContent>
			</CardShell>
		);

	let body: ReactNode;
	if (runMeasures === undefined)
		body = capabilities.error
			? failed(capabilities.error, () => void capabilities.refetch())
			: skeleton;
	else if (!runMeasures.is_available)
		body = (
			<CardContent className="flex flex-col gap-4">
				<div className="flex flex-col gap-1">
					<p>
						{t`Built-in statistics need run values, which this server does not keep.`}
					</p>
					<p className="text-foreground-secondary text-sm">
						{runMeasures.detail}
					</p>
				</div>
				<CustomStatisticsSummary
					network={network}
					link={statisticsLink(
						project,
						name,
						version ?? null,
						BY_COMPONENT_TYPE,
					)}
					readable={false}
				/>
			</CardContent>
		);
	else if (measureKeys === undefined || link === undefined)
		body = vocabulary.error
			? failed(vocabulary.error, () => void vocabulary.refetch())
			: skeleton;
	else {
		let table: ReactNode;
		if (expired)
			table = <ResultsExpired error={measures.error} earlier={earlier} />;
		else if (measures.data === undefined)
			table = measures.error ? (
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={measures.error}
					onRetry={() => void measures.refetch()}
				/>
			) : (
				skeleton
			);
		else {
			const notes = [
				...(measures.data.measures_computing.length > 0
					? [
							t`Still being worked out from the solve: ${measures.data.measures_computing
								.map((each) => measureLabel(i18n, each))
								.join(", ")}`,
						]
					: []),
				...measures.data.measures_unavailable.map(
					({ name: measure, detail }) =>
						t`${measureLabel(i18n, measure)}: ${detail}`,
				),
			];
			table = (
				<>
					{notes.length > 0 && (
						<div
							role="status"
							aria-label={t`Table status`}
							className="flex flex-col gap-1 text-foreground-secondary text-sm"
						>
							{notes.map((note) => (
								<p key={note}>{note}</p>
							))}
						</div>
					)}
					<div aria-busy={updating} className={updating ? "opacity-60" : ""}>
						<BuiltInTable
							ref={grid}
							measures={measures.data}
							className="h-72"
						/>
					</div>
				</>
			);
		}
		body = (
			<CardContent className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-2">
					<span
						aria-hidden="true"
						className="text-foreground-secondary text-xs"
					>
						{t`Group by`}
					</span>
					<ToggleGroup
						size="xs"
						aria-label={t`Group by`}
						value={[shown ?? ""]}
						onValueChange={(next) => {
							const [group] = next;
							if (group !== undefined) setAsked(group);
						}}
					>
						{cardGroupings(measureKeys).map((group) => (
							<ToggleGroupItem key={group} value={group}>
								{keyLabel(i18n, group)}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				</div>
				<div className="flex flex-col gap-2">{table}</div>
				<CustomStatisticsSummary
					network={network}
					link={link}
					readable={true}
				/>
			</CardContent>
		);
	}

	return (
		<CardShell
			subtitle={subtitle}
			actions={
				link !== undefined && (
					<>
						<Button
							variant="outline"
							size="sm"
							disabled={measures.data === undefined || updating || expired}
							onClick={() =>
								grid.current?.exportCsv({
									fileName: `${name}${fileVersion}-statistics-by-${shown}`,
									allColumns: true,
								})
							}
						>
							<Download data-icon="inline-start" />
							{t`Export CSV`}
						</Button>
						<Link
							{...link}
							className="inline-flex items-center gap-1 whitespace-nowrap px-1.5 font-medium text-brand text-sm underline-offset-4 hover:underline"
						>
							{t`Open table`}
							<ArrowRight className="size-3.5" />
						</Link>
					</>
				)
			}
		>
			{body}
		</CardShell>
	);
}

function CardShell({
	subtitle,
	actions,
	children,
}: {
	subtitle: string | null;
	actions?: ReactNode;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<Card aria-label={t`Statistics`}>
			<CardHeader className="h-auto min-h-10 flex-wrap py-2">
				<div className="flex min-w-0 flex-col">
					<CardTitle>{t`Statistics`}</CardTitle>
					{subtitle !== null && (
						<CardDescription className="text-xs">{subtitle}</CardDescription>
					)}
				</div>
				{actions && <CardAction className="gap-2">{actions}</CardAction>}
			</CardHeader>
			{children}
		</Card>
	);
}
