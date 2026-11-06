import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { readProblem } from "#/features/forms/problem";
import { calledMeasures } from "#/features/networks/measures";
import { seriesHeader } from "#/features/series/csv";
import { versionBodyQueryOptions } from "#/features/versions/version-body";
import { saveFile } from "#/lib/save-file";
import type { DerivedValueCells } from "#/sdk/generated/model/derivedValueCells";
import type { DerivedValueResult } from "#/sdk/generated/model/derivedValueResult";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FrameworkMeasures } from "#/sdk/generated/model/frameworkMeasures";
import type { MeasureDescription } from "#/sdk/generated/model/measureDescription";
import type { Run } from "#/sdk/generated/model/run";
import { getGetFrameworkMeasuresQueryOptions } from "#/sdk/generated/registry/registry";
import { getGetRunDerivedValuesQueryOptions } from "#/sdk/generated/runs/runs";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { formatCell, ShapedGrid, scaleFor, writeCsv } from "./cells";
import { RUN_POLL_MS } from "./run-status";
import { StillComputing, Unavailable } from "./still-computing";

export function RunDerivedValues({ run }: { run: Run }) {
	const results = useQuery(
		getGetRunDerivedValuesQueryOptions(run.id, {
			query: {
				refetchInterval: ({ state }) =>
					(state.data?.measures_computing.length ?? 0) > 0
						? RUN_POLL_MS
						: false,
			},
		}),
	);
	const input = run.network;
	const network = useQuery({
		...versionBodyQueryOptions({
			project: input?.project ?? "",
			network: input?.name ?? "",
			version: input?.version_id ?? "",
		}),
		enabled: input != null,
	});
	const framework = network.data?.framework;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	}).data;
	if (results.error !== null) {
		return (
			<Alert variant="destructive">
				<AlertDescription>
					{readProblem(results.error)?.detail ??
						"Could not work out the derived values."}
				</AlertDescription>
			</Alert>
		);
	}
	if (results.data === undefined) {
		return null;
	}
	const {
		derived_values: values,
		timesteps,
		measures_computing,
		measures_unavailable,
	} = results.data;
	return (
		<div className="flex flex-col gap-4">
			<StillComputing measures={measures_computing} />
			<Unavailable measures={measures_unavailable} />
			{values.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No derived values.
					{run.network != null && (
						<>
							{" "}
							<Link
								to="/projects/$project/networks/$name"
								params={{
									project: run.network.project,
									name: run.network.name,
								}}
								className="text-link"
							>
								Add one on the network page
							</Link>
						</>
					)}
				</p>
			) : (
				values.map((value) => (
					<DerivedValue
						key={value.name}
						runId={run.id}
						measures={measures}
						value={value}
						timesteps={timesteps}
					/>
				))
			)}
		</div>
	);
}

function DerivedValue({
	runId,
	measures,
	value: { name, expression, unit, description, value, problem },
	timesteps,
}: {
	runId: string;
	measures: FrameworkMeasures | undefined;
	value: DerivedValueResult;
	timesteps: readonly string[];
}) {
	return (
		<section
			aria-label={name}
			className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
		>
			<header className="flex flex-wrap items-start gap-x-3 gap-y-1">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className="font-medium">{name}</h3>
					<code className="break-all text-muted-foreground text-xs">
						{expression}
					</code>
					<CalledUnits called={calledMeasures(measures, expression)} />
					{description !== "" && (
						<p className="text-muted-foreground text-sm">{description}</p>
					)}
				</div>
				{value !== null && (
					<Button
						variant="outline"
						size="sm"
						onClick={() =>
							saveFile(
								`run-${runId}-${name}.csv`,
								new Blob([derivedCsv(name, unit, value, timesteps)], {
									type: "text/csv",
								}),
							)
						}
					>
						<DownloadSimpleIcon data-icon="inline-start" />
						Download CSV
					</Button>
				)}
			</header>
			{problem !== null ? (
				<p className="text-destructive text-sm">{problem.message}</p>
			) : (
				value !== null && (
					<Shaped name={name} unit={unit} value={value} timesteps={timesteps} />
				)
			)}
		</section>
	);
}

function CalledUnits({ called }: { called: readonly MeasureDescription[] }) {
	if (called.length === 0) {
		return null;
	}
	return (
		<ul
			aria-label="Units"
			className="flex flex-wrap gap-x-3 text-muted-foreground text-xs"
		>
			{called.map(({ name, unit }) => (
				<li key={name}>
					<span className="font-mono">{name}</span> {unit}
				</li>
			))}
		</ul>
	);
}

function cellsOf({ rows }: DerivedValueCells) {
	return rows.flatMap((row) => row.values ?? [row.total]);
}

function Shaped({
	name,
	unit,
	value,
	timesteps,
}: {
	name: string;
	unit: string;
	value: DerivedValueCells;
	timesteps: readonly string[];
}) {
	const scale = scaleFor(unit, cellsOf(value));
	const columns = useMemo(
		() => [
			{
				key: "value",
				headerName: scale.unit === "" ? "Value" : scale.unit,
				exportHeader: seriesHeader(name, scale.unit === "" ? null : scale.unit),
				rows: value.rows,
				format: (cell: ExtendedFloat | null | undefined) =>
					formatCell(cell, scale.divisor),
			},
		],
		[name, scale.unit, scale.divisor, value.rows],
	);
	if (value.dimensions.length > 0) {
		return (
			<ShapedGrid
				dimensions={value.dimensions}
				timesteps={timesteps}
				columns={columns}
			/>
		);
	}
	return (
		<p className="flex items-baseline gap-2">
			<span className="font-medium text-3xl tabular-nums">
				{formatCell(value.rows[0]?.total, scale.divisor)}
			</span>
			{scale.unit !== "" && (
				<span className="text-muted-foreground">{scale.unit}</span>
			)}
		</p>
	);
}

function derivedCsv(
	name: string,
	unit: string,
	value: DerivedValueCells,
	timesteps: readonly string[],
): string {
	const header = seriesHeader(name, unit === "" ? null : unit);
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	if (byComponent && overTime) {
		return writeCsv(
			[
				"timestep",
				...value.rows.map((row) =>
					seriesHeader(row.component ?? "", unit === "" ? null : unit),
				),
			],
			timesteps.map((timestep, index) => [
				timestep,
				...value.rows.map((row) => row.values?.[index] ?? null),
			]),
		);
	}
	if (overTime) {
		const values = value.rows[0]?.values ?? [];
		return writeCsv(
			["timestep", header],
			timesteps.map((timestep, index) => [timestep, values[index] ?? null]),
		);
	}
	if (byComponent) {
		return writeCsv(
			["component", header],
			value.rows.map((row) => [row.component, row.total]),
		);
	}
	return writeCsv([header], [[value.rows[0]?.total ?? null]]);
}
