import { DownloadSimpleIcon } from "@phosphor-icons/react";
import {
	keepPreviousData,
	queryOptions,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import type { MeasureQuery } from "@tz-ps-conductor/sdk/generated/model/measureQuery";
import type { MeasureValues } from "@tz-ps-conductor/sdk/generated/model/measureValues";
import type { RunMeasures as Measures } from "@tz-ps-conductor/sdk/generated/model/runMeasures";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useMemo, useState } from "react";
import { capabilitiesQueryOptions } from "#/features/capabilities/capabilities";
import { readProblem } from "#/features/forms/problem";
import {
	keyColumn,
	scaleFor,
	ValuesGrid,
	valueColumn,
	writeCsv,
} from "#/features/runs/cells";
import { pollWhile } from "#/features/runs/run-status";
import {
	isComputing,
	StillComputing,
	Unavailable,
} from "#/features/runs/still-computing";
import { seriesHeader } from "#/features/series/csv";
import { formatCount } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

export const BY_COMPONENT = "component";
export const TYPE = "component_type";

export function groupKeys(grouping: string): string[] {
	return grouping === BY_COMPONENT ? [TYPE, BY_COMPONENT] : [grouping];
}

export function keyLabel(key: string): string {
	if (key === TYPE) {
		return "Component type";
	}
	return key.charAt(0).toUpperCase() + key.slice(1);
}

function measureLabel(name: string): string {
	return name
		.split("_")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

export function measuresQueryOptions(
	id: string,
	query: MeasureQuery,
	enabled = true,
) {
	return queryOptions({
		queryKey: [...getQueryRunMeasuresMutationKey(), id, query],
		queryFn: ({ signal }) => queryRunMeasures(id, query, { signal }),
		placeholderData: keepPreviousData,
		enabled,
		refetchInterval: pollWhile(isComputing),
	});
}

export function BuiltInStatistics({
	id,
	framework,
}: {
	id: string;
	framework: string;
}) {
	const {
		data: { run_measures: capability },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	if (!capability.is_available) {
		return <p className="text-muted-foreground text-sm">{capability.detail}</p>;
	}
	return <MeasuresTable id={id} framework={framework} />;
}

function useMeasureKeys(framework: string): string[] {
	const vocabulary = useQuery(
		getGetFrameworkConstraintVocabularyQueryOptions(framework),
	);
	return vocabulary.data?.measure_keys ?? [];
}

function MeasuresTable({ id, framework }: { id: string; framework: string }) {
	const [grouping, setGrouping] = useState(BY_COMPONENT);
	const [filters, setFilters] = useState<Record<string, string[]>>({});
	const keys = useMeasureKeys(framework);
	const query = { group_by: groupKeys(grouping), filters };
	const measures = useQuery(measuresQueryOptions(id, query));
	const groupings = [BY_COMPONENT, TYPE, ...keys];

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-start gap-3">
				<search
					aria-label="Grouping and filters"
					className="flex flex-1 flex-wrap items-end gap-3"
				>
					<Select
						value={grouping}
						items={groupings.map((value) => ({
							value,
							label: value === BY_COMPONENT ? "Component" : keyLabel(value),
						}))}
						onValueChange={(value) => value !== null && setGrouping(value)}
					>
						<SelectTrigger aria-label="Group by" className="min-w-40">
							<span className="text-muted-foreground">Group by</span>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{groupings.map((value) => (
								<SelectItem key={value} value={value}>
									{value === BY_COMPONENT ? "Component" : keyLabel(value)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{[TYPE, ...keys].map((key) => (
						<FilterSelect
							key={key}
							id={id}
							filterKey={key}
							chosen={filters[key] ?? []}
							onChange={(values) => {
								const { [key]: _left, ...others } = filters;
								setFilters(
									values.length === 0 ? others : { ...others, [key]: values },
								);
							}}
						/>
					))}
				</search>
				{measures.data !== undefined && (
					<Button
						variant="outline"
						onClick={() =>
							saveFile(
								`run-${id}-measures.csv`,
								new Blob([measuresCsv(measures.data)], { type: "text/csv" }),
							)
						}
					>
						<DownloadSimpleIcon data-icon="inline-start" />
						Download CSV
					</Button>
				)}
			</div>
			{measures.error !== null ? (
				<Alert variant="destructive">
					<AlertDescription>
						{readProblem(measures.error)?.detail ??
							"Could not read the built-in statistics."}
					</AlertDescription>
				</Alert>
			) : (
				measures.data !== undefined && (
					<>
						<StillComputing measures={measures.data.measures_computing} />
						<Unavailable measures={measures.data.measures_unavailable} />
						<MeasuresGrid measures={measures.data} />
					</>
				)
			)}
		</div>
	);
}

function FilterSelect({
	id,
	filterKey,
	chosen,
	onChange,
}: {
	id: string;
	filterKey: string;
	chosen: readonly string[];
	onChange: (values: string[]) => void;
}) {
	const [open, setOpen] = useState(false);
	const taken = useQuery(
		measuresQueryOptions(
			id,
			{ group_by: [filterKey], filters: {} },
			open || chosen.length > 0,
		),
	);
	const values = [
		...new Set([
			...chosen,
			...(taken.data?.measures ?? []).flatMap(({ rows }) =>
				rows.flatMap(({ group }) => group[filterKey] ?? []),
			),
		]),
	].sort();
	const label = keyLabel(filterKey);
	return (
		<Select
			multiple
			value={[...chosen]}
			open={open}
			onOpenChange={setOpen}
			items={values.map((value) => ({ value, label: value }))}
			onValueChange={(next) => onChange(next)}
		>
			<SelectTrigger aria-label={label} className="min-w-36">
				<SelectValue>
					{(shown: string[]) =>
						shown.length === 0
							? `Any ${label.toLowerCase()}`
							: shown.length === 1
								? shown[0]
								: `${formatCount(shown.length)} chosen`
					}
				</SelectValue>
			</SelectTrigger>
			<SelectContent>
				{values.map((value) => (
					<SelectItem key={value} value={value}>
						{value}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

type Group = (string | null)[];

function groupOf(
	keys: readonly string[],
	group: Record<string, string | null>,
) {
	return keys.map((key) => group[key] ?? null);
}

function compareGroups(a: Group, b: Group): number {
	for (const [index, left] of a.entries()) {
		const right = b[index] ?? null;
		if (left !== right) {
			if (left === null) {
				return -1;
			}
			if (right === null) {
				return 1;
			}
			return left < right ? -1 : 1;
		}
	}
	return 0;
}

function tabulate({ group_by: keys, measures }: Measures) {
	const groups = new Map<string, Group>();
	const totals = measures.map((measure) => {
		const byGroup = new Map<string, number>();
		for (const row of measure.rows) {
			const group = groupOf(keys, row.group);
			const key = JSON.stringify(group);
			groups.set(key, group);
			byGroup.set(key, row.total);
		}
		return byGroup;
	});
	const rows = [...groups.entries()].sort(([, a], [, b]) =>
		compareGroups(a, b),
	);
	return { keys, rows, totals };
}

function isOverTime(measure: MeasureValues) {
	return measure.dimensions.includes("time");
}

interface GroupRow {
	key: string;
	group: Group;
	totals: (number | undefined)[];
}

const groupRowId = (row: GroupRow) => row.key;

// One scale per unit, so columns in the same unit read side by side in the same prefix.
function scalesByUnit(
	measures: readonly MeasureValues[],
	totals: readonly Map<string, number>[],
) {
	const cellsByUnit = new Map<string, number[]>();
	measures.forEach(({ unit }, index) => {
		const cells = cellsByUnit.get(unit) ?? [];
		for (const total of totals[index]?.values() ?? []) {
			cells.push(total);
		}
		cellsByUnit.set(unit, cells);
	});
	return new Map(
		[...cellsByUnit].map(([unit, cells]) => [unit, scaleFor(unit, cells)]),
	);
}

function MeasuresGrid({ measures: answered }: { measures: Measures }) {
	const { columns, rows } = useMemo(() => {
		const measures = {
			...answered,
			measures: answered.measures.filter(
				({ name, rows }) =>
					rows.length > 0 || answered.measures_computing.includes(name),
			),
		};
		const { keys, rows, totals } = tabulate(measures);
		const scales = scalesByUnit(measures.measures, totals);
		return {
			columns: [
				...keys.map((key, index) =>
					keyColumn<GroupRow>({
						colId: `group:${key}`,
						headerName: keyLabel(key),
						key: (row) => row.group[index] ?? null,
						compact: true,
					}),
				),
				...measures.measures.map((measure, index) => {
					const scale = scales.get(measure.unit) ?? {
						unit: measure.unit,
						divisor: 1,
					};
					return valueColumn<GroupRow>({
						colId: `measure:${measure.name}`,
						headerName: measureLabel(measure.name),
						headerSubtitle: scale.unit,
						headerHint: isOverTime(measure) ? "Total over time" : undefined,
						compact: true,
						exportHeader: seriesHeader(measure.name, scale.unit),
						divisor: scale.divisor,
						cell: (row) => row.totals[index],
					});
				}),
			],
			rows: rows.map(([key, group]) => ({
				key,
				group,
				totals: totals.map((byGroup) => byGroup.get(key)),
			})),
		};
	}, [answered]);
	return (
		<ValuesGrid
			aria-label="Measures"
			columns={columns}
			rows={rows}
			rowId={groupRowId}
			height="h-[32rem]"
		/>
	);
}

function measuresCsv(measures: Measures): string {
	const { keys, rows, totals } = tabulate(measures);
	return writeCsv(
		[
			...keys,
			...measures.measures.map(({ name, unit }) => seriesHeader(name, unit)),
		],
		rows.map(([key, group]) => [
			...group,
			...totals.map((byGroup) => byGroup.get(key) ?? null),
		]),
	);
}
