import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	type Dispatch,
	type ReactNode,
	type SetStateAction,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { type DataGridHandle, inGridPopup } from "@/components/data-grid";
import { GridBesidePanel } from "@/features/components/grid-beside-panel";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { BuiltInTable } from "@/features/statistics/built-in-table";
import { CustomStatistics } from "@/features/statistics/custom-statistics";
import { MeasureSeriesPanel } from "@/features/statistics/measure-series-panel";
import { ResultsExpired } from "@/features/statistics/results-expired";
import {
	type BuiltInStatistics,
	useBuiltInStatistics,
} from "@/features/statistics/use-built-in-statistics";
import {
	BY_COMPONENT_TYPE,
	groupings,
	keyLabel,
	type MeasureSeries,
	measuresQueryOptions,
	type StatisticsFilters,
} from "@/features/statistics/utils";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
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
				<>
					<StatisticsTabBuiltIn
						key={`${project}/${name}/${version ?? ""}/${network.data.results_run_id}`}
						network={network.data}
						earlier={version !== undefined}
						group={group}
						onGroupChange={onGroupChange}
					/>
					<CustomStatistics
						key={`${project}/${name}/${network.data.version_id}/${network.data.results_run_id}/custom`}
						network={network.data}
						earlier={version !== undefined}
					/>
				</>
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
	const [filters, setFilters] = useState<StatisticsFilters>({});
	const built = useBuiltInStatistics(network, { group, filters });
	let content: ReactNode;
	if (built.stage === "unsolved")
		content = (
			<StatisticsTabState title={t`No built-in statistics yet`}>
				{earlier
					? t`No solve wrote this version's results.`
					: t`Solve the network to see its statistics.`}
			</StatisticsTabState>
		);
	else if (built.stage === "loading") content = <StatisticsTabLoading />;
	else if (built.stage === "failed")
		content = (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={built.error}
				onRetry={built.retry}
			/>
		);
	else if (built.stage === "unavailable")
		content = (
			<StatisticsTabState title={t`No built-in statistics here`}>
				{built.detail}
			</StatisticsTabState>
		);
	else
		content = (
			<StatisticsTabTable
				network={network}
				earlier={earlier}
				built={built}
				filters={filters}
				onFiltersChange={setFilters}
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

function StatisticsTabTable({
	network,
	earlier,
	built: { runId, measureKeys, shown, view, updating, exportable, notes },
	filters,
	onFiltersChange,
	onGroupChange,
}: {
	network: Network;
	earlier: boolean;
	built: Extract<BuiltInStatistics, { stage: "ready" }>;
	filters: StatisticsFilters;
	onFiltersChange: Dispatch<SetStateAction<StatisticsFilters>>;
	onGroupChange: (group: string) => void;
}) {
	const { t, i18n } = useLingui();
	const grid = useRef<DataGridHandle>(null);
	const readOnly = useReadOnlyVersion();
	const [opened, setOpened] = useState<{
		series: MeasureSeries;
		key: number;
	}>();
	const openSeries = useCallback(
		(series: MeasureSeries) =>
			setOpened((was) => ({ series, key: (was?.key ?? 0) + 1 })),
		[],
	);
	const panelCard = useRef<HTMLElement>(null);
	const panelHeading = useId();
	useEffect(() => {
		if (opened !== undefined) panelCard.current?.focus();
	}, [opened]);
	const offered = groupings(measureKeys).map((value) => ({
		value,
		label: keyLabel(i18n, value),
	}));
	const version =
		earlier && readOnly !== null ? `-v${readOnly.version_number}` : "";
	let body: ReactNode;
	if (view.kind === "expired")
		body = <ResultsExpired error={view.error} earlier={earlier} />;
	else if (view.kind === "failed")
		body = (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={view.error}
				onRetry={view.retry}
			/>
		);
	else if (view.kind === "loading") body = <StatisticsTabLoading />;
	else
		body = (
			<div className="flex h-128 flex-col">
				<GridBesidePanel
					panelKey="statistics-series"
					initial={400}
					grid={
						<div
							aria-busy={updating}
							className={cn(
								"flex min-h-0 min-w-0 flex-1 flex-col transition-opacity",
								updating && "opacity-60",
							)}
						>
							<BuiltInTable
								ref={grid}
								measures={view.measures}
								runId={runId}
								filters={updating ? null : filters}
								framework={network.framework}
								onSeriesOpen={openSeries}
								className="min-h-0 flex-1"
							/>
						</div>
					}
					panel={
						opened !== undefined && (
							<Card
								ref={panelCard}
								tabIndex={-1}
								aria-labelledby={panelHeading}
								onKeyDown={(event) => {
									if (
										event.key !== "Escape" ||
										event.defaultPrevented ||
										inGridPopup(event.target)
									)
										return;
									event.preventDefault();
									setOpened(undefined);
								}}
								className="max-h-1/2 min-h-0 w-full shrink-0 outline-none md:max-h-none"
							>
								<MeasureSeriesPanel
									key={opened.key}
									series={opened.series}
									headingId={panelHeading}
									onClose={() => setOpened(undefined)}
								/>
							</Card>
						)
					}
				/>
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
								onFiltersChange(({ [key]: _left, ...others }) =>
									values.length === 0 ? others : { ...others, [key]: values },
								)
							}
						/>
					))}
				</search>
				<Button
					variant="outline"
					disabled={!exportable}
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
				className="flex flex-col gap-1 text-sm text-foreground-secondary empty:sr-only"
			>
				{notes.map(({ text, retry }) => (
					<p key={text} className="flex flex-wrap items-center gap-x-2">
						{text}
						{retry && (
							<Button variant="link" size="xs" onClick={retry}>
								{t`Try again`}
							</Button>
						)}
					</p>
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
	const [opened, setOpened] = useState(false);
	const asked = opened || chosen.length > 0;
	// Shares its key with the table grouped by this key, whose failure is the table's.
	const taken = useQuery({
		...measuresQueryOptions(runId, { group_by: [filterKey], filters: {} }),
		enabled: asked,
	});
	const failed = asked && taken.error !== null;
	const values = [
		...new Set([
			...chosen,
			...(taken.data?.measures ?? []).flatMap(({ rows }) =>
				rows.flatMap(({ group }) => group[filterKey] ?? []),
			),
		]),
	].sort((a, b) => a.localeCompare(b));
	const shownValue = (value: string) => (value === "" ? "—" : value);
	const label = keyLabel(i18n, filterKey);
	const failedId = useId();
	let note: string | null = null;
	if (failed) note = t`Couldn't read the values.`;
	else if (taken.isPending) note = t`Loading…`;
	else if (values.length === 0)
		note = taken.data?.measures_computing.length
			? t`Still being worked out from the solve…`
			: t`No values`;
	return (
		<StatisticsTabField label={label}>
			<div className="flex items-center gap-1">
				<Select
					multiple
					value={[...chosen]}
					open={open}
					onOpenChange={(next) => {
						setOpen(next);
						if (next) setOpened(true);
					}}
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
						{note !== null && (
							<p className="px-2 py-1.5 text-sm text-muted-foreground">
								{note}
							</p>
						)}
					</SelectContent>
				</Select>
				{failed && (
					<>
						<span id={failedId} className="sr-only">
							{t`Couldn't read the ${label} values.`}
						</span>
						<Button
							variant="link"
							size="xs"
							aria-describedby={failedId}
							onClick={() => void taken.refetch()}
						>
							{t`Try again`}
						</Button>
					</>
				)}
			</div>
		</StatisticsTabField>
	);
}
