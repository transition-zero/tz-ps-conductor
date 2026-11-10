import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import {
	keepPreviousData,
	type QueryClient,
	queryOptions,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComparedDerivedValue } from "@tz-ps-composer/sdk/generated/model/comparedDerivedValue";
import type { ComparedRun } from "@tz-ps-composer/sdk/generated/model/comparedRun";
import type { DerivedValueCellRow } from "@tz-ps-composer/sdk/generated/model/derivedValueCellRow";
import type { ExtendedFloat } from "@tz-ps-composer/sdk/generated/model/extendedFloat";
import type { RunComparison } from "@tz-ps-composer/sdk/generated/model/runComparison";
import type { RunComparisonQuery } from "@tz-ps-composer/sdk/generated/model/runComparisonQuery";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import {
	compareRuns,
	getCompareRunsMutationKey,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { useMemo, useState } from "react";
import { readProblem } from "#/features/forms/problem";
import { runFacts } from "#/features/networks/latest-run";
import { projectLabel } from "#/features/projects/reserved-project";
import {
	BY_COMPONENT,
	groupKeys,
	keyLabel,
	TYPE,
} from "#/features/statistics/built-in-statistics";
import { RunResultsLink } from "#/features/versions/version-components";
import type { DataGridColumn } from "#/lib/data-grid";
import { shortId } from "#/lib/short-id";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { buttonVariants } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import {
	formatCell,
	keyColumn,
	type Scale,
	type ShapedColumn,
	ShapedGrid,
	scaleFor,
	ValuesGrid,
	valueColumn,
} from "./cells";
import { pollWhile } from "./run-status";
import { isComputing, StillComputing, Unavailable } from "./still-computing";

const WHOLE_RUN = "";

// The ids joined by commas, which a run id never holds: the router reads a search value
// as one string.
export interface RunComparisonSearch {
	runs: string;
}

export function readRunComparisonSearch(
	search: Record<string, unknown>,
): RunComparisonSearch {
	return { runs: typeof search.runs === "string" ? search.runs : "" };
}

export function comparedRunIds(search: RunComparisonSearch): string[] {
	return search.runs.split(",").filter((id) => id !== "");
}

export function runComparisonSearch(
	ids: readonly string[],
): RunComparisonSearch {
	return { runs: ids.join(",") };
}

function groupingKeys(grouping: string): string[] {
	return grouping === WHOLE_RUN ? [] : groupKeys(grouping);
}

function comparisonQueryOptions(query: RunComparisonQuery) {
	return queryOptions({
		queryKey: [...getCompareRunsMutationKey(), query],
		queryFn: ({ signal }) => compareRuns(query, { signal }),
		placeholderData: keepPreviousData,
		retry: false,
		refetchInterval: pollWhile((data: RunComparison | undefined) =>
			(data?.runs ?? []).some(isComputing),
		),
	});
}

export function loadRunComparisonPage(
	queryClient: QueryClient,
	search: RunComparisonSearch,
) {
	const runs = comparedRunIds(search);
	if (runs.length >= 2) {
		void queryClient.prefetchQuery(
			comparisonQueryOptions({ runs, group_by: [] }),
		);
	}
}

export function RunComparisonPage({ search }: { search: RunComparisonSearch }) {
	const runs = comparedRunIds(search);
	if (runs.length < 2) {
		return (
			<Empty className="absolute inset-0">
				<EmptyHeader>
					<EmptyTitle>Choose two runs</EmptyTitle>
					<EmptyDescription>
						Choose two runs or more to compare.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Link to="/runs" className={buttonVariants({ variant: "outline" })}>
						Go to Runs
					</Link>
				</EmptyContent>
			</Empty>
		);
	}
	return <Comparison runs={runs} />;
}

function Comparison({ runs }: { runs: string[] }) {
	const [grouping, setGrouping] = useState(WHOLE_RUN);
	const comparison = useQuery(
		comparisonQueryOptions({ runs, group_by: groupingKeys(grouping) }),
	);
	const frameworks = [
		...new Set(comparison.data?.runs.map(({ framework }) => framework) ?? []),
	];
	const vocabularies = useQueries({
		queries: frameworks.map((framework) =>
			getGetFrameworkConstraintVocabularyQueryOptions(framework),
		),
	});
	const keys = [
		...new Set(
			vocabularies.flatMap(({ data }) =>
				(data?.filter_keys ?? []).filter((key) => key !== "name"),
			),
		),
	];
	const groupings = [WHOLE_RUN, TYPE, BY_COMPONENT, ...keys];
	const labelOf = (value: string) =>
		value === WHOLE_RUN
			? "Whole run"
			: value === BY_COMPONENT
				? "Component"
				: keyLabel(value);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>Compare runs</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
			{comparison.error !== null ? (
				<Alert variant="destructive">
					<AlertDescription>
						{readProblem(comparison.error)?.detail ??
							"Could not compare the runs."}
					</AlertDescription>
				</Alert>
			) : (
				comparison.data !== undefined && (
					<>
						<Notes comparison={comparison.data} />
						<PageSection
							title="Measures"
							actions={
								<Select
									value={grouping}
									items={groupings.map((value) => ({
										value,
										label: labelOf(value),
									}))}
									onValueChange={(value) =>
										value !== null && setGrouping(value)
									}
								>
									<SelectTrigger
										aria-label="Group by"
										className="ml-auto min-w-40"
									>
										<span className="text-muted-foreground">Group by</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{groupings.map((value) => (
											<SelectItem key={value} value={value}>
												{labelOf(value)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							}
						>
							<MeasuresTable comparison={comparison.data} />
						</PageSection>
						<PageSection title="Custom statistics">
							<DerivedValues comparison={comparison.data} />
						</PageSection>
					</>
				)
			)}
		</PageBody>
	);
}

function runLabel({ run }: ComparedRun): string {
	return run.network?.name ?? shortId(run.id);
}

function runSubtitle({ run }: ComparedRun): string {
	return `${run.network == null ? shortId(run.id) : projectLabel(run.network.project)} · ${runFacts(run)}`;
}

function RunLink({ compared }: { compared: ComparedRun }) {
	return (
		<RunResultsLink
			run={compared.run}
			aria-label={`Open ${runLabel(compared)}`}
			className="text-link"
		>
			<ArrowSquareOutIcon />
		</RunResultsLink>
	);
}

// A run's column header: its network, its project and when it ran, and a link to it.
function runHeader(compared: ComparedRun) {
	return {
		headerName: runLabel(compared),
		headerSubtitle: runSubtitle(compared),
		headerEnd: <RunLink compared={compared} />,
		exportHeader: runLabel(compared),
	};
}

// A row of one value per run. Runs in one unit take one scale; where the runs' units
// differ, `cellUnits` names each run's, and the cell shows it.
interface ComparedRow {
	key: string;
	name: string;
	unit: string;
	group: (string | null)[];
	cells: Cell[];
	divisors: number[];
	cellUnits: string[] | null;
	absent: boolean[];
}

const BY_RUN = "By run";

function scalesByUnit(
	units: readonly string[],
	cells: readonly Cell[],
): Scale[] {
	const byUnit = new Map(
		[...new Set(units)].map((unit) => [
			unit,
			scaleFor(
				unit,
				cells.filter((_, index) => units[index] === unit),
			),
		]),
	);
	return units.map((unit) => byUnit.get(unit) ?? { unit, divisor: 1 });
}

function formatComparedCell(
	cell: Cell | undefined,
	row: ComparedRow,
	index: number,
) {
	const shown = formatCell(cell, row.divisors[index]);
	const unit = row.cellUnits?.[index];
	return unit === undefined || cell === null || cell === undefined
		? shown
		: `${shown} ${unit}`;
}

const comparedRowId = (row: ComparedRow) => row.key;

function comparedColumns(
	nameHeader: string,
	keys: readonly string[],
	runs: readonly ComparedRun[],
): DataGridColumn<ComparedRow>[] {
	return [
		{
			...keyColumn<ComparedRow>({
				colId: "name",
				headerName: nameHeader,
				key: (row) => row.name,
			}),
			width: 300,
			cellClass: "font-mono",
		},
		{
			colId: "unit",
			headerName: "Unit",
			width: 200,
			valueGetter: ({ data }) => data?.unit,
			cellClass: "text-muted-foreground",
		},
		...keys.map((key, index) =>
			keyColumn<ComparedRow>({
				colId: `group:${key}`,
				headerName: keyLabel(key),
				key: (row) => row.group[index] ?? null,
			}),
		),
		...runs.map((compared, index) => ({
			...valueColumn<ComparedRow>({
				colId: `run:${compared.run.id}`,
				...runHeader(compared),
				cell: (row) => row.cells[index],
				format: (cell, row) =>
					row.absent[index]
						? "Not provided"
						: formatComparedCell(cell, row, index),
			}),
			cellClass: (row: ComparedRow | undefined) =>
				row?.absent[index] ? "text-muted-foreground text-xs" : undefined,
		})),
	];
}

function Notes({ comparison }: { comparison: RunComparison }) {
	return (
		<div className="flex flex-col gap-1">
			{comparison.timesteps === null && (
				<p className="text-muted-foreground text-sm">
					The runs are on different time axes, so values per timestep are left
					out.
				</p>
			)}
			{comparison.runs.map((compared) =>
				compared.measures_computing.length === 0 &&
				compared.measures_unavailable.length === 0 ? null : (
					<div
						key={compared.run.id}
						className="flex items-baseline gap-1 text-muted-foreground text-sm"
					>
						<span className="font-medium">{runLabel(compared)}:</span>
						<div>
							<StillComputing measures={compared.measures_computing} />
							<Unavailable measures={compared.measures_unavailable} />
						</div>
					</div>
				),
			)}
		</div>
	);
}

function MeasuresTable({ comparison }: { comparison: RunComparison }) {
	const { runs, group_by: keys, measures } = comparison;
	const columns = useMemo(
		() => comparedColumns("Measure", keys, runs),
		[keys, runs],
	);
	const rows = useMemo(
		() =>
			measures.flatMap((measure) =>
				measure.rows.map((row): ComparedRow => {
					const cells = row.cells.map((cell) => cell?.total ?? null);
					const scales = scalesByUnit(measure.units, cells);
					const isOneUnit = new Set(measure.units).size <= 1;
					return {
						key: `${measure.name} ${JSON.stringify(row.group)}`,
						name: measure.name,
						unit: `${isOneUnit ? (scales[0]?.unit ?? "") : BY_RUN}${measure.dimensions.includes("time") ? " · total over time" : ""}`,
						group: keys.map((key) => row.group[key] ?? null),
						cells,
						divisors: scales.map(({ divisor }) => divisor),
						cellUnits: isOneUnit ? null : scales.map(({ unit }) => unit),
						absent: runs.map(({ run }) => measure.absent_from.includes(run.id)),
					};
				}),
			),
		[measures, keys, runs],
	);
	if (measures.length === 0) {
		return <p className="text-muted-foreground text-sm">No measures.</p>;
	}
	return (
		<ValuesGrid
			aria-label="Measures"
			columns={columns}
			rows={rows}
			rowId={comparedRowId}
			height="h-[32rem]"
		/>
	);
}

type Cell = ExtendedFloat | null;

interface DerivedRow {
	key: string;
	component: string | null;
	cells: Cell[];
}

function sharedUnit({ results }: ComparedDerivedValue): string {
	const units = new Set(
		results.flatMap((result) => (result === null ? [] : [result.unit])),
	);
	return units.size === 1 ? ([...units][0] ?? "") : "";
}

// The totals hold only values with no time dimension: a total over time of a price or a
// share means nothing.
function derivedRows(value: ComparedDerivedValue, width: number): DerivedRow[] {
	const rows = new Map<string, DerivedRow>();
	value.results.forEach((result, index) => {
		if (result?.value?.dimensions.includes("time")) {
			return;
		}
		for (const row of result?.value?.rows ?? []) {
			const key = `${row.component_type ?? ""}\u0000${row.component ?? ""}`;
			const held = rows.get(key) ?? {
				key,
				component: row.component,
				cells: Array<Cell>(width).fill(null),
			};
			held.cells[index] = row.total;
			rows.set(key, held);
		}
	});
	return [...rows.values()];
}

function isOverTime({ results }: ComparedDerivedValue): boolean {
	return results.some((result) => result?.value?.dimensions.includes("time"));
}

const NO_KEYS: string[] = [];

function DerivedValues({ comparison }: { comparison: RunComparison }) {
	const { runs, derived_values: values, timesteps } = comparison;
	const columns = useMemo(
		() => comparedColumns("Custom statistic", NO_KEYS, runs),
		[runs],
	);
	const rows = useMemo(
		() =>
			values.flatMap((value) => {
				const unit = sharedUnit(value);
				return derivedRows(value, runs.length).map((row): ComparedRow => {
					const scale = scaleFor(unit, row.cells);
					return {
						key: `${value.name} ${row.key}`,
						name:
							row.component === null
								? value.name
								: `${value.name} · ${row.component}`,
						unit: scale.unit,
						group: [],
						cells: row.cells,
						divisors: row.cells.map(() => scale.divisor),
						cellUnits: null,
						absent: runs.map(() => false),
					};
				});
			}),
		[values, runs],
	);
	if (values.length === 0) {
		return (
			<p className="text-muted-foreground text-sm">No custom statistics.</p>
		);
	}
	const problems = values.flatMap(({ name, results }) =>
		results.flatMap((result, index) =>
			result?.problem == null || result.problem.severity === "warning"
				? []
				: [
						`${name} in ${runLabel(runs[index] as ComparedRun)}: ${result.problem.message}`,
					],
		),
	);
	const warnings = [
		...new Set(
			values.flatMap(({ name, results }) =>
				results.flatMap((result) =>
					result?.problem?.severity === "warning"
						? [`${name}: ${result.problem.message}`]
						: [],
				),
			),
		),
	];
	return (
		<div className="flex flex-col gap-4">
			<ValuesGrid
				aria-label="Derived values"
				columns={columns}
				rows={rows}
				rowId={comparedRowId}
				height="h-[32rem]"
			/>
			{warnings.map((warning) => (
				<p key={warning} className="text-muted-foreground text-sm">
					{warning}
				</p>
			))}
			{problems.map((problem) => (
				<p key={problem} className="text-destructive text-sm">
					{problem}
				</p>
			))}
			{timesteps !== null &&
				values
					.filter(isOverTime)
					.map((value) => (
						<OverTime
							key={value.name}
							value={value}
							runs={runs}
							timesteps={timesteps}
						/>
					))}
		</div>
	);
}

function OverTime({
	value,
	runs,
	timesteps,
}: {
	value: ComparedDerivedValue;
	runs: readonly ComparedRun[];
	timesteps: readonly string[];
}) {
	const dimensions = useMemo(
		() =>
			value.results.find((result) => result?.value != null)?.value
				?.dimensions ?? [],
		[value],
	);
	const unit = sharedUnit(value);
	const scale: Scale = scaleFor(
		unit,
		value.results.flatMap((result) =>
			(result?.value?.rows ?? []).flatMap((row) => row.values ?? []),
		),
	);
	const columns = useMemo(
		() =>
			runs.map((compared, index): ShapedColumn => {
				const result = value.results[index];
				const isSameShape =
					JSON.stringify(result?.value?.dimensions) ===
					JSON.stringify(dimensions);
				return {
					key: `run:${compared.run.id}`,
					...runHeader(compared),
					rows: isSameShape ? (result?.value?.rows ?? []).map(toShapedRow) : [],
					format: (cell) => formatCell(cell, scale.divisor),
				};
			}),
		[runs, value, dimensions, scale.divisor],
	);
	return (
		<section
			aria-label={`${value.name} over time`}
			className="flex flex-col gap-2"
		>
			<h3 className="font-medium">
				<span className="font-mono">{value.name}</span>
				<span className="ms-2 font-normal text-muted-foreground text-xs">
					{scale.unit}
				</span>
			</h3>
			<ShapedGrid
				aria-label={value.name}
				dimensions={dimensions}
				timesteps={timesteps}
				columns={columns}
			/>
		</section>
	);
}

function toShapedRow(row: DerivedValueCellRow) {
	return { component: row.component, total: row.total, values: row.values };
}
