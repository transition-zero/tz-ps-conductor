import {
	keepPreviousData,
	type QueryClient,
	queryOptions,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { readProblem } from "#/features/forms/problem";
import { runFacts } from "#/features/networks/latest-run";
import { projectLabel } from "#/features/projects/reserved-project";
import { shortId } from "#/lib/short-id";
import type { ComparedDerivedValue } from "#/sdk/generated/model/comparedDerivedValue";
import type { ComparedMeasure } from "#/sdk/generated/model/comparedMeasure";
import type { ComparedRun } from "#/sdk/generated/model/comparedRun";
import type { DerivedValueCellRow } from "#/sdk/generated/model/derivedValueCellRow";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { RunComparison } from "#/sdk/generated/model/runComparison";
import type { RunComparisonQuery } from "#/sdk/generated/model/runComparisonQuery";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "#/sdk/generated/registry/registry";
import {
	compareRuns,
	getCompareRunsMutationKey,
} from "#/sdk/generated/runs/runs";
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
import { formatCell, type Scale, ShapedTable, scaleFor } from "./cells";
import { BY_COMPONENT, groupKeys, keyLabel, TYPE } from "./run-measures";
import { RUN_POLL_MS } from "./run-status";
import { StillComputing, Unavailable } from "./still-computing";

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
		refetchInterval: ({ state }) =>
			state.data?.runs.some(
				({ measures_computing }) => measures_computing.length > 0,
			)
				? RUN_POLL_MS
				: false,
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
						<PageSection title="Derived values">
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

function RunHeader({ compared }: { compared: ComparedRun }) {
	const { run } = compared;
	return (
		<>
			<Link
				to="/runs/$id"
				params={{ id: run.id }}
				search={{ tab: "results" }}
				className="block font-medium font-mono text-link"
			>
				{runLabel(compared)}
			</Link>
			<span className="block">
				{run.network == null
					? shortId(run.id)
					: projectLabel(run.network.project)}
				{" · "}
				{runFacts(run)}
			</span>
		</>
	);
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

function TableShell({
	label,
	runs,
	corner,
	children,
}: {
	label: string;
	runs: readonly ComparedRun[];
	corner: readonly string[];
	children: ReactNode;
}) {
	return (
		<div className="max-h-[32rem] overflow-auto rounded-xl bg-card ring-1 ring-foreground/10">
			<table aria-label={label} className="w-full whitespace-nowrap text-sm">
				<thead className="sticky top-0 bg-card text-muted-foreground text-xs">
					<tr>
						{corner.map((heading) => (
							<th
								key={heading}
								scope="col"
								className="px-3 py-2 text-start font-normal uppercase tracking-wide"
							>
								{heading}
							</th>
						))}
						{runs.map((compared) => (
							<th
								key={compared.run.id}
								scope="col"
								className="px-3 py-2 text-end font-normal"
							>
								<RunHeader compared={compared} />
							</th>
						))}
					</tr>
				</thead>
				<tbody className="tabular-nums">{children}</tbody>
			</table>
		</div>
	);
}

function NameHead({ name, unit }: { name: string; unit: string }) {
	return (
		<th scope="row" className="px-3 py-1.5 text-start font-normal">
			<span className="font-mono">{name}</span>
			{unit !== "" && (
				<span className="ms-2 text-muted-foreground text-xs">{unit}</span>
			)}
		</th>
	);
}

function MeasuresTable({ comparison }: { comparison: RunComparison }) {
	const { runs, group_by: keys, measures } = comparison;
	if (measures.length === 0) {
		return <p className="text-muted-foreground text-sm">No measures.</p>;
	}
	return (
		<TableShell
			label="Measures"
			runs={runs}
			corner={["Measure", ...keys.map(keyLabel)]}
		>
			{measures.flatMap((measure) =>
				measure.rows.map((row) => (
					<MeasureRow
						key={`${measure.name} ${JSON.stringify(row.group)}`}
						measure={measure}
						keys={keys}
						group={row.group}
						cells={row.cells.map((cell) => cell?.total ?? null)}
						runs={runs}
					/>
				)),
			)}
		</TableShell>
	);
}

function MeasureRow({
	measure,
	keys,
	group,
	cells,
	runs,
}: {
	measure: ComparedMeasure;
	keys: readonly string[];
	group: Record<string, string | null>;
	cells: readonly (number | null)[];
	runs: readonly ComparedRun[];
}) {
	const scale = scaleFor(measure.unit, cells);
	return (
		<tr className="border-t">
			<NameHead
				name={measure.name}
				unit={`${scale.unit}${measure.dimensions.includes("time") ? " · total over time" : ""}`}
			/>
			{keys.map((key) => (
				<th
					key={key}
					scope="row"
					className="px-3 py-1.5 text-start font-normal"
				>
					{group[key] ?? "—"}
				</th>
			))}
			{runs.map((compared, index) => (
				<td key={compared.run.id} className="px-3 py-1.5 text-end">
					{measure.absent_from.includes(compared.run.id) ? (
						<span className="text-muted-foreground text-xs">Not provided</span>
					) : (
						formatCell(cells[index], scale.divisor)
					)}
				</td>
			))}
		</tr>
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

function derivedRows(value: ComparedDerivedValue, width: number): DerivedRow[] {
	const rows = new Map<string, DerivedRow>();
	value.results.forEach((result, index) => {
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

function DerivedValues({ comparison }: { comparison: RunComparison }) {
	const { runs, derived_values: values, timesteps } = comparison;
	if (values.length === 0) {
		return <p className="text-muted-foreground text-sm">No derived values.</p>;
	}
	const problems = values.flatMap(({ name, results }) =>
		results.flatMap((result, index) =>
			result?.problem == null
				? []
				: [
						`${name} in ${runLabel(runs[index] as ComparedRun)}: ${result.problem.message}`,
					],
		),
	);
	return (
		<div className="flex flex-col gap-4">
			<TableShell label="Derived values" runs={runs} corner={["Derived value"]}>
				{values.flatMap((value) => {
					const unit = sharedUnit(value);
					return derivedRows(value, runs.length).map((row) => {
						const scale = scaleFor(unit, row.cells);
						return (
							<tr key={`${value.name} ${row.key}`} className="border-t">
								<NameHead
									name={
										row.component === null
											? value.name
											: `${value.name} · ${row.component}`
									}
									unit={`${scale.unit}${isOverTime(value) ? " · total over time" : ""}`}
								/>
								{row.cells.map((cell, index) => (
									<td
										key={runs[index]?.run.id ?? index}
										className="px-3 py-1.5 text-end"
									>
										{formatCell(cell, scale.divisor)}
									</td>
								))}
							</tr>
						);
					});
				})}
			</TableShell>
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
	const dimensions =
		value.results.find((result) => result?.value != null)?.value?.dimensions ??
		[];
	const unit = sharedUnit(value);
	const scale: Scale = scaleFor(
		unit,
		value.results.flatMap((result) =>
			(result?.value?.rows ?? []).flatMap((row) => row.values ?? []),
		),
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
			<ShapedTable
				label={value.name}
				dimensions={dimensions}
				timesteps={timesteps}
				columns={runs.map((compared, index) => {
					const result = value.results[index];
					const isSameShape =
						JSON.stringify(result?.value?.dimensions) ===
						JSON.stringify(dimensions);
					return {
						key: compared.run.id,
						header: <RunHeader compared={compared} />,
						rows: isSameShape
							? (result?.value?.rows ?? []).map(toShapedRow)
							: [],
						format: (cell) => formatCell(cell, scale.divisor),
					};
				})}
			/>
		</section>
	);
}

function toShapedRow(row: DerivedValueCellRow) {
	return { component: row.component, total: row.total, values: row.values };
}
