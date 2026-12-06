import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useRef, useState } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { BuiltInTable } from "@/features/statistics/built-in-table";
import {
	BY_COMPONENT_TYPE,
	grouping,
	groupings,
	groupKeys,
	keyLabel,
	measureLabel,
	measuresQueryOptions,
	type StatisticsFilters,
} from "@/features/statistics/utils";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { Download, Sigma } from "@/ui/icons";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";

export interface StatisticsTabProps {
	project: string;
	name: string;
	// An earlier version, read only; the current one when undefined.
	version?: string;
	group: string | undefined;
	onGroupChange: (group: string) => void;
}

export function StatisticsTab({
	project,
	name,
	version,
	group,
	onGroupChange,
}: StatisticsTabProps) {
	const { t } = useLingui();
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	if (isApiNotFound(network.error)) throw notFound();
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			<h1 className="font-semibold text-2xl">{t`Statistics`}</h1>
			{network.data !== undefined ? (
				<StatisticsTabBuiltIn
					key={`${project}/${name}/${network.data.version_id}`}
					network={network.data}
					earlier={version !== undefined}
					group={group}
					onGroupChange={onGroupChange}
				/>
			) : network.error ? (
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={network.error}
					onRetry={() => void network.refetch()}
				/>
			) : (
				<StatisticsTabLoading />
			)}
		</div>
	);
}

function StatisticsTabLoading() {
	const { t } = useLingui();
	return (
		<div role="status" aria-label={t`Loading statistics`}>
			<Skeleton className="h-96 w-full rounded-xl bg-foreground/8" />
		</div>
	);
}

function StatisticsTabState({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<Empty className="min-h-64 border">
			<EmptyHeader>
				<EmptyMedia>
					<Sigma className="size-5 text-muted-foreground" />
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				{children && <EmptyDescription>{children}</EmptyDescription>}
			</EmptyHeader>
		</Empty>
	);
}

function StatisticsTabBuiltIn({
	network,
	earlier,
	group,
	onGroupChange,
}: {
	network: Network;
	earlier: boolean;
	group: string | undefined;
	onGroupChange: (group: string) => void;
}) {
	const { t } = useLingui();
	const runId = network.results_run_id ?? undefined;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
		enabled: runId !== undefined && runMeasures?.is_available === true,
	});
	let content: ReactNode;
	if (runId === undefined)
		content = (
			<StatisticsTabState title={t`No built-in statistics yet`}>
				{earlier
					? t`No solve wrote this version's results.`
					: t`Solve the network to see its statistics.`}
			</StatisticsTabState>
		);
	else if (runMeasures === undefined)
		content = capabilities.error ? (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={capabilities.error}
				onRetry={() => void capabilities.refetch()}
			/>
		) : (
			<StatisticsTabLoading />
		);
	else if (!runMeasures.is_available)
		content = (
			<StatisticsTabState title={t`No built-in statistics here`}>
				{runMeasures.detail}
			</StatisticsTabState>
		);
	else if (vocabulary.data === undefined)
		content = vocabulary.error ? (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={vocabulary.error}
				onRetry={() => void vocabulary.refetch()}
			/>
		) : (
			<StatisticsTabLoading />
		);
	else
		content = (
			<StatisticsTabTable
				network={network}
				runId={runId}
				earlier={earlier}
				measureKeys={vocabulary.data.measure_keys}
				group={group}
				onGroupChange={onGroupChange}
			/>
		);
	return (
		<section
			aria-label={t`Built-in statistics`}
			className="flex flex-col gap-3"
		>
			{content}
		</section>
	);
}

const isExpired = (error: unknown) =>
	problemOf(error)?.type === "/problems/results-expired";

function StatisticsTabTable({
	network,
	runId,
	earlier,
	measureKeys,
	group,
	onGroupChange,
}: {
	network: Network;
	runId: string;
	earlier: boolean;
	measureKeys: readonly string[];
	group: string | undefined;
	onGroupChange: (group: string) => void;
}) {
	const { t, i18n } = useLingui();
	const [filters, setFilters] = useState<StatisticsFilters>({});
	const grid = useRef<DataGridHandle>(null);
	const readOnly = useReadOnlyVersion();
	const shown = grouping(measureKeys, group);
	const measures = useQuery({
		...measuresQueryOptions(runId, { group_by: groupKeys(shown), filters }),
		placeholderData: keepPreviousData,
	});
	const offered = groupings(measureKeys).map((value) => ({
		value,
		label: keyLabel(i18n, value),
	}));
	const updating = measures.isPlaceholderData;
	const notes = [
		...(updating ? [t`Updating the table…`] : []),
		...(measures.data?.measures_computing.length
			? [
					t`Still being worked out from the solve: ${measures.data.measures_computing
						.map((each) => measureLabel(i18n, each))
						.join(", ")}`,
				]
			: []),
		...(measures.data?.measures_unavailable ?? []).map(
			({ name, detail }) => t`${measureLabel(i18n, name)}: ${detail}`,
		),
	];
	const version =
		earlier && readOnly !== null ? `-v${readOnly.version_number}` : "";
	let body: ReactNode;
	if (isExpired(measures.error))
		body = (
			<div role="alert" className="flex flex-col gap-1 rounded-lg border p-4">
				<p className="font-medium">{t`This solve's results are no longer kept`}</p>
				<p className="text-sm text-foreground-secondary">
					{problemOf(measures.error)?.detail}
				</p>
				{!earlier && (
					<p className="text-sm text-foreground-secondary">
						{t`Solve the network again to see its statistics.`}
					</p>
				)}
			</div>
		);
	else if (measures.error)
		body = (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={measures.error}
				onRetry={() => void measures.refetch()}
			/>
		);
	else if (measures.data === undefined) body = <StatisticsTabLoading />;
	else
		body = (
			<div
				aria-busy={updating}
				className={cn("transition-opacity", updating && "opacity-60")}
			>
				<BuiltInTable ref={grid} measures={measures.data} className="h-128" />
			</div>
		);
	return (
		<>
			<div className="flex flex-wrap items-end gap-3">
				<search
					aria-label={t`Group and filter the statistics`}
					className="flex flex-1 flex-wrap items-end gap-3"
				>
					<StatisticsTabField label={t`Group by`}>
						<Select
							value={shown}
							items={offered}
							onValueChange={(next) => next !== null && onGroupChange(next)}
						>
							<SelectTrigger aria-label={t`Group by`} className="min-w-40">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{offered.map(({ value, label }) => (
									<SelectItem key={value} value={value}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</StatisticsTabField>
					{[BY_COMPONENT_TYPE, ...measureKeys].map((key) => (
						<StatisticsTabFilter
							key={key}
							runId={runId}
							filterKey={key}
							chosen={filters[key] ?? []}
							onChange={(values) =>
								setFilters(({ [key]: _left, ...others }) =>
									values.length === 0 ? others : { ...others, [key]: values },
								)
							}
						/>
					))}
				</search>
				<Button
					variant="outline"
					disabled={
						measures.data === undefined || updating || measures.error !== null
					}
					onClick={() =>
						grid.current?.exportCsv({
							fileName: `${network.name}${version}-statistics-by-${shown}`,
							allColumns: true,
						})
					}
				>
					<Download data-icon="inline-start" />
					{t`Export CSV`}
				</Button>
			</div>
			<div
				role="status"
				aria-label={t`Table status`}
				className="flex flex-col gap-1 text-sm text-foreground-secondary empty:hidden"
			>
				{notes.map((note) => (
					<p key={note}>{note}</p>
				))}
			</div>
			{body}
		</>
	);
}

function StatisticsTabField({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1">
			<span
				aria-hidden="true"
				className="font-medium text-foreground-secondary text-xs"
			>
				{label}
			</span>
			{children}
		</div>
	);
}

function StatisticsTabFilter({
	runId,
	filterKey,
	chosen,
	onChange,
}: {
	runId: string;
	filterKey: string;
	chosen: readonly string[];
	onChange: (values: string[]) => void;
}) {
	const { t, i18n } = useLingui();
	const [open, setOpen] = useState(false);
	const taken = useQuery({
		...measuresQueryOptions(runId, { group_by: [filterKey], filters: {} }),
		enabled: open || chosen.length > 0,
	});
	const values = [
		...new Set([
			...chosen,
			...(taken.data?.measures ?? []).flatMap(({ rows }) =>
				rows.flatMap(({ group }) => group[filterKey] ?? []),
			),
		]),
	].sort((a, b) => a.localeCompare(b));
	// A key held blank reads as the table's unset key.
	const shownValue = (value: string) => (value === "" ? "—" : value);
	const label = keyLabel(i18n, filterKey);
	let note: ReactNode = null;
	if (taken.error)
		note = (
			<div className="flex flex-col items-start gap-2 px-2 py-1.5 text-sm">
				<p>{t`Couldn't read the values.`}</p>
				<Button
					variant="outline"
					size="xs"
					onClick={() => void taken.refetch()}
				>
					{t`Try again`}
				</Button>
			</div>
		);
	else if (taken.isPending)
		note = <p className="px-2 py-1.5 text-sm">{t`Loading…`}</p>;
	else if (values.length === 0)
		note = <p className="px-2 py-1.5 text-sm">{t`No values`}</p>;
	return (
		<StatisticsTabField label={label}>
			<Select
				multiple
				value={[...chosen]}
				open={open}
				onOpenChange={setOpen}
				items={values.map((value) => ({ value, label: shownValue(value) }))}
				onValueChange={(next: string[]) => onChange(next)}
			>
				<SelectTrigger aria-label={label} className="min-w-35">
					<SelectValue>
						{(picked: string[]) =>
							picked.length === 0 ? t`Any` : picked.map(shownValue).join(", ")
						}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{values.map((value) => (
						<SelectItem
							key={value}
							value={value}
							aria-label={value === "" ? t`Not set` : undefined}
						>
							{shownValue(value)}
						</SelectItem>
					))}
					{note}
				</SelectContent>
			</Select>
		</StatisticsTabField>
	);
}
