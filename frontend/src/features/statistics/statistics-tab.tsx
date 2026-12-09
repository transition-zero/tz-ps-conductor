import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	type Dispatch,
	type ReactNode,
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { type DataGridHandle, inGridPopup } from "@/components/data-grid";
import {
	FilterBar,
	type FilterBarChipControls,
	type FilterBarFilter,
	FilterBarValues,
} from "@/components/filter-bar";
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
	groupKeys,
	keyLabel,
	type MeasureSeries,
	type MeasuresTarget,
	measureColumnId,
	measureLabel,
	measuresQueryOptions,
	type StatisticsFilters,
	type StatisticsSearch,
	type StatisticsSeriesSearch,
	sameRow,
	sameSeries,
	seriesUnit,
	tabGroupings,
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
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const NO_FILTERS: StatisticsFilters = {};

export interface StatisticsTabProps {
	project: string;
	name: string;
	// An earlier version, read only; the current one when undefined.
	version?: string;
	search: StatisticsSearch;
	// Merged into the address's search; a key set to undefined leaves it.
	onSearchChange: (change: StatisticsSearch, replace?: boolean) => void;
}

export function StatisticsTab({
	project,
	name,
	version,
	search,
	onSearchChange,
}: StatisticsTabProps) {
	const { t } = useLingui();
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	if (isApiNotFound(network.error)) throw notFound();
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			{network.data === undefined && <StatisticsTabHeading />}
			{network.data !== undefined ? (
				<>
					<StatisticsTabBuiltIn
						key={`${project}/${name}/${version ?? ""}/${network.data.version_id}`}
						network={network.data}
						version={version}
						earlier={version !== undefined}
						search={search}
						onSearchChange={onSearchChange}
					/>
					<CustomStatistics
						key={`${project}/${name}/${network.data.version_id}/custom`}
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

function StatisticsTabHeading({ children }: { children?: ReactNode }) {
	const { t } = useLingui();
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
			<h1 className="text-title font-semibold">{t`Statistics`}</h1>
			{children}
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
	version,
	earlier,
	search: { group, series, filter },
	onSearchChange,
}: {
	network: Network;
	// An earlier version read from its own page; the current one when undefined.
	version: string | undefined;
	earlier: boolean;
	search: StatisticsSearch;
	onSearchChange: (change: StatisticsSearch, replace?: boolean) => void;
}) {
	const { t, i18n } = useLingui();
	const filters = filter ?? NO_FILTERS;
	const setFilters = (next: SetStateAction<StatisticsFilters>) => {
		const value = typeof next === "function" ? next(filters) : next;
		onSearchChange({
			filter: Object.keys(value).length === 0 ? undefined : value,
		});
	};
	const built = useBuiltInStatistics(network, { group, filters, version });
	const ready = built.stage === "ready" ? built : undefined;
	const grid = useRef<DataGridHandle>(null);
	const groupBy = useRef<HTMLDivElement>(null);
	const readOnly = useReadOnlyVersion();
	const fileSuffix =
		earlier && readOnly !== null ? `-v${readOnly.version_number}` : "";
	let content: ReactNode;
	if (built.stage === "unsolved")
		content = (
			<StatisticsTabState title={t`No built-in statistics yet`}>
				{earlier
					? t`This version holds no results.`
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
				grid={grid}
				askedGroup={group}
				series={series}
				onFocusLost={() =>
					groupBy.current
						?.querySelector<HTMLElement>('[aria-pressed="true"]')
						?.focus()
				}
				onSeriesChange={(next, replace) =>
					onSearchChange({ group: built.shown, series: next }, replace)
				}
			/>
		);
	return (
		<>
			<StatisticsTabHeading>
				{ready !== undefined && (
					<>
						<div className="flex flex-wrap items-center gap-2">
							<span
								aria-hidden="true"
								className="text-foreground-secondary text-xs"
							>
								{t`Group by`}
							</span>
							<ToggleGroup
								ref={groupBy}
								size="xs"
								className="max-w-full flex-wrap"
								aria-label={t`Group by`}
								value={[ready.shown]}
								onValueChange={(next) => {
									const [chosen] = next;
									if (chosen !== undefined)
										onSearchChange({ group: chosen, series: undefined });
								}}
							>
								{tabGroupings(ready.measureKeys).map((each) => (
									<ToggleGroupItem key={each} value={each}>
										{keyLabel(i18n, each)}
									</ToggleGroupItem>
								))}
							</ToggleGroup>
						</div>
						<Button
							variant="outline"
							className="ms-auto"
							disabled={!ready.exportable}
							onClick={() =>
								grid.current?.exportCsv({
									fileName: `${network.name}${fileSuffix}-statistics-by-${ready.shown}`,
									allColumns: true,
								})
							}
						>
							<Download data-icon="inline-start" />
							{t`Export CSV`}
						</Button>
					</>
				)}
			</StatisticsTabHeading>
			<section
				aria-label={t`Built-in statistics`}
				className="flex flex-col gap-3"
			>
				{content}
			</section>
		</>
	);
}

function StatisticsTabTable({
	network,
	earlier,
	built: { target, measureKeys, shown, view, updating, notes },
	filters,
	onFiltersChange,
	grid,
	askedGroup,
	series,
	onFocusLost,
	onSeriesChange,
}: {
	network: Network;
	earlier: boolean;
	built: Extract<BuiltInStatistics, { stage: "ready" }>;
	filters: StatisticsFilters;
	onFiltersChange: Dispatch<SetStateAction<StatisticsFilters>>;
	grid: RefObject<DataGridHandle | null>;
	// The grouping the address asks for, which a series was opened under; the one shown
	// differs where the framework does not offer it.
	askedGroup: string | undefined;
	series: StatisticsSeriesSearch | undefined;
	onFocusLost: () => void;
	onSeriesChange: (
		series: StatisticsSeriesSearch | undefined,
		replace?: boolean,
	) => void;
}) {
	const { t, i18n } = useLingui();
	const keys = groupKeys(shown);
	const unit =
		view.kind === "table" &&
		!updating &&
		series !== undefined &&
		askedGroup === shown
			? seriesUnit(view.measures, keys, series)
			: undefined;
	const resolved: MeasureSeries | undefined =
		series === undefined || unit === undefined
			? undefined
			: {
					target,
					measure: series.measure,
					label: measureLabel(i18n, series.measure),
					unit,
					keys,
					group: series.row,
					filters,
					name: series.row
						.map((each) => (each === "" ? t`Not set` : each))
						.join(" · "),
				};
	// While the table is read again, the series last shown stays rather than flicker.
	const [kept, setKept] = useState(resolved);
	if (!updating && kept !== resolved && !sameSeries(kept, resolved))
		setKept(resolved);
	const opened = updating
		? kept !== undefined &&
			series !== undefined &&
			askedGroup === shown &&
			sameRow(kept, keys, series)
			? kept
			: undefined
		: resolved;
	const settledWithout =
		series !== undefined &&
		(askedGroup !== shown ||
			(view.kind === "table" &&
				!updating &&
				resolved === undefined &&
				!view.measures.measures_computing.includes(series.measure)));
	const latestChange = useRef(onSeriesChange);
	const latestFocusLost = useRef(onFocusLost);
	useLayoutEffect(() => {
		latestChange.current = onSeriesChange;
		latestFocusLost.current = onFocusLost;
	});
	useEffect(() => {
		if (settledWithout) latestChange.current(undefined, true);
	}, [settledWithout]);
	// A pointer's click leaves focus in the grid, where a copy or a range starts; a key, or
	// an address, takes it to the panel.
	const focusPanel = useRef(true);
	const openSeries = useCallback(
		({ measure, group }: MeasureSeries, byKey: boolean) => {
			focusPanel.current = byKey;
			latestChange.current({ measure, row: [...group] });
		},
		[],
	);
	const [focusCell, setFocusCell] = useState<{
		rowId: string;
		colId: string;
	}>();
	const close = () => onSeriesChange(undefined);
	const panelCard = useRef<HTMLElement>(null);
	const panelHeading = useId();
	const openedKey =
		opened === undefined || series === undefined
			? undefined
			: JSON.stringify([keys, series]);
	const lastShown = useRef<StatisticsSeriesSearch>(undefined);
	// However the panel goes, by its close, Escape or Back, focus it held goes back to
	// the series' cell; focus a filter took stays there.
	useEffect(() => {
		if (openedKey !== undefined) {
			lastShown.current = (
				JSON.parse(openedKey) as [string[], StatisticsSeriesSearch]
			)[1];
			if (focusPanel.current) panelCard.current?.focus();
			focusPanel.current = true;
			return;
		}
		const last = lastShown.current;
		lastShown.current = undefined;
		if (
			last === undefined ||
			(document.activeElement !== null &&
				document.activeElement !== document.body)
		)
			return;
		const rowId = JSON.stringify(last.row);
		if (grid.current?.isShown(rowId) === true)
			setFocusCell({ rowId, colId: measureColumnId(last.measure) });
		else if (grid.current?.hasShownRows() === true) grid.current.focus();
		else latestFocusLost.current();
	}, [openedKey, grid]);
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
								target={target}
								filters={updating ? null : filters}
								framework={network.framework}
								onSeriesOpen={openSeries}
								seriesOnCellClick
								focusCell={focusCell}
								onFocusCellUsed={() => setFocusCell(undefined)}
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
									close();
								}}
								className="max-h-1/2 min-h-0 w-full shrink-0 outline-none md:max-h-none"
							>
								<MeasureSeriesPanel
									key={openedKey}
									series={opened}
									stale={updating}
									headingId={panelHeading}
									onClose={close}
								/>
							</Card>
						)
					}
				/>
			</div>
		);
	return (
		<>
			<div className="flex">
				<FilterBar
					label={t`Filter the statistics`}
					onClear={() => onFiltersChange({})}
					filters={() =>
						[BY_COMPONENT_TYPE, ...measureKeys].map((key): FilterBarFilter => {
							const chosen = filters[key] ?? [];
							const change = (values: string[]) =>
								onFiltersChange(({ [key]: _left, ...others }) =>
									values.length === 0 ? others : { ...others, [key]: values },
								);
							return {
								key,
								label: key,
								held: chosen.length > 0,
								remove: () => change([]),
								chip: (controls) => (
									<StatisticsTabFilter
										target={target}
										filterKey={key}
										chosen={chosen}
										onChange={change}
										{...controls}
									/>
								),
							};
						})
					}
				/>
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

function StatisticsTabFilter({
	target,
	filterKey,
	chosen,
	onChange,
	...controls
}: FilterBarChipControls & {
	target: MeasuresTarget;
	filterKey: string;
	chosen: readonly string[];
	onChange: (values: string[]) => void;
}) {
	const { t } = useLingui();
	const asked = controls.open || chosen.length > 0;
	// Shares its key with the table grouped by this key, whose failure is the table's.
	const taken = useQuery({
		...measuresQueryOptions(target, { group_by: [filterKey], filters: {} }),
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
	].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
	const label = filterKey;
	let note: ReactNode;
	if (failed)
		note = (
			<p className="flex flex-wrap items-center gap-x-2 px-3 py-1.5 text-muted-foreground">
				{t`Couldn't read the ${label} values.`}
				<Button
					variant="link"
					size="xs"
					onClick={async (event) => {
						// Some browsers drop focus to the page when this button goes with the
						// failure; it belongs in the list it brought back.
						const picker = event.currentTarget.closest("[role=dialog]");
						const answered = await taken.refetch();
						if (!answered.isError)
							picker?.querySelector<HTMLElement>("input")?.focus();
					}}
				>
					{t`Try again`}
				</Button>
			</p>
		);
	else if (taken.isPending)
		note = <p className="px-3 py-1.5 text-muted-foreground">{t`Loading…`}</p>;
	else if (values.length === 0)
		note = (
			<p className="px-3 py-1.5 text-muted-foreground">
				{taken.data?.measures_computing.length
					? t`Still being worked out…`
					: t`No values`}
			</p>
		);
	return (
		<FilterBarValues
			field={label}
			options={values}
			values={chosen}
			valueLabel={(value) => (value === "" ? t`Not set` : value)}
			note={note}
			onChange={onChange}
			{...controls}
		/>
	);
}
