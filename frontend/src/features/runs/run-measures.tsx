import { DownloadSimpleIcon } from "@phosphor-icons/react";
import {
	keepPreviousData,
	queryOptions,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import { capabilitiesQueryOptions } from "#/features/capabilities/capabilities";
import { readProblem } from "#/features/forms/problem";
import { seriesHeader } from "#/features/series/csv";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { formatCount } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import type { MeasureQuery } from "#/sdk/generated/model/measureQuery";
import type { MeasureValues } from "#/sdk/generated/model/measureValues";
import type { RunMeasures as Measures } from "#/sdk/generated/model/runMeasures";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "#/sdk/generated/registry/registry";
import {
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "#/sdk/generated/runs/runs";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { formatCell, scaleFor, writeCsv } from "./cells";
import { RUN_POLL_MS } from "./run-status";
import { StillComputing, Unavailable } from "./still-computing";

const BY_COMPONENT = "component";
const TYPE = "component_type";

function groupKeys(grouping: string): string[] {
	return grouping === BY_COMPONENT ? [TYPE, BY_COMPONENT] : [grouping];
}

function keyLabel(key: string): string {
	if (key === TYPE) {
		return "Component type";
	}
	return key.charAt(0).toUpperCase() + key.slice(1);
}

function measuresQueryOptions(id: string, query: MeasureQuery, enabled = true) {
	return queryOptions({
		queryKey: [...getQueryRunMeasuresMutationKey(), id, query],
		queryFn: ({ signal }) => queryRunMeasures(id, query, { signal }),
		placeholderData: keepPreviousData,
		enabled,
		refetchInterval: ({ state }) =>
			(state.data?.measures_computing.length ?? 0) > 0 ? RUN_POLL_MS : false,
	});
}

export function RunMeasures({
	id,
	solved,
}: {
	id: string;
	solved: VersionRef | undefined;
}) {
	const {
		data: { run_measures: capability },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	if (!capability.is_available) {
		return <p className="text-muted-foreground text-sm">{capability.detail}</p>;
	}
	return <MeasuresTable id={id} solved={solved} />;
}

function useFilterKeys(solved: VersionRef | undefined): string[] {
	const network = useQuery({
		...versionBodyQueryOptions(
			solved ?? { project: "", network: "", version: "" },
		),
		enabled: solved !== undefined,
	});
	const framework = network.data?.framework;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	return (vocabulary.data?.filter_keys ?? []).filter((key) => key !== "name");
}

function MeasuresTable({
	id,
	solved,
}: {
	id: string;
	solved: VersionRef | undefined;
}) {
	const [grouping, setGrouping] = useState(BY_COMPONENT);
	const [filters, setFilters] = useState<Record<string, string[]>>({});
	const keys = useFilterKeys(solved);
	const query = { group_by: groupKeys(grouping), filters };
	const measures = useQuery(measuresQueryOptions(id, query));
	const groupings = [BY_COMPONENT, TYPE, ...keys];

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-start gap-3">
				<search
					aria-label="Measures"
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
							"Could not read the measures."}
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

function MeasuresGrid({ measures }: { measures: Measures }) {
	const { keys, rows, totals } = tabulate(measures);
	const scales = measures.measures.map((measure, index) =>
		scaleFor(measure.unit, totals[index]?.values() ?? []),
	);
	return (
		<div className="max-h-[32rem] overflow-auto rounded-xl bg-card ring-1 ring-foreground/10">
			<table aria-label="Measures" className="w-full whitespace-nowrap text-sm">
				<thead className="sticky top-0 bg-card text-muted-foreground text-xs">
					<tr>
						{keys.map((key) => (
							<th
								key={key}
								scope="col"
								className="px-3 py-2 text-start font-normal uppercase tracking-wide"
							>
								{keyLabel(key)}
							</th>
						))}
						{measures.measures.map((measure, index) => (
							<th
								key={measure.name}
								scope="col"
								className="px-3 py-2 text-end font-normal"
							>
								<span className="block font-mono text-foreground">
									{measure.name}
								</span>
								<span className="block">
									{scales[index]?.unit}
									{isOverTime(measure) && " · total over time"}
								</span>
							</th>
						))}
					</tr>
				</thead>
				<tbody className="tabular-nums">
					{rows.map(([key, group]) => (
						<tr key={key} className="border-t">
							{group.map((value, index) => (
								<td key={keys[index]} className="px-3 py-1.5">
									{value ?? "—"}
								</td>
							))}
							{measures.measures.map((measure, index) => (
								<td key={measure.name} className="px-3 py-1.5 text-end">
									{formatCell(totals[index]?.get(key), scales[index]?.divisor)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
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
