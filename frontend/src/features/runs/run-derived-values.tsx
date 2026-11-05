import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { readProblem } from "#/features/forms/problem";
import { seriesHeader } from "#/features/series/csv";
import { saveFile } from "#/lib/save-file";
import type { DerivedValueCells } from "#/sdk/generated/model/derivedValueCells";
import type { DerivedValueResult } from "#/sdk/generated/model/derivedValueResult";
import type { Run } from "#/sdk/generated/model/run";
import { getGetRunDerivedValuesQueryOptions } from "#/sdk/generated/runs/runs";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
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
	scaleFor,
	ValuesGrid,
	valueColumn,
	writeCsv,
} from "./cells";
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
	value: { name, expression, unit, description, value, problem },
	timesteps,
}: {
	runId: string;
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

const NO_VALUES: Cell[] = [];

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
	const header = scale.unit === "" ? "Value" : scale.unit;
	const exportHeader = seriesHeader(
		name,
		scale.unit === "" ? null : scale.unit,
	);
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	if (byComponent && overTime) {
		return (
			<ComponentSeries
				header={header}
				exportHeader={exportHeader}
				divisor={scale.divisor}
				value={value}
				timesteps={timesteps}
			/>
		);
	}
	if (overTime) {
		return (
			<Series
				header={header}
				exportHeader={exportHeader}
				divisor={scale.divisor}
				values={value.rows[0]?.values ?? NO_VALUES}
				timesteps={timesteps}
			/>
		);
	}
	if (byComponent) {
		return (
			<ByComponent
				header={header}
				exportHeader={exportHeader}
				divisor={scale.divisor}
				rows={value.rows}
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

type Cell = DerivedValueCells["rows"][number]["total"];
type ComponentRow = DerivedValueCells["rows"][number];

interface Shown {
	header: string;
	exportHeader: string;
	divisor: number;
}

const componentOf = (row: ComponentRow) => row.component ?? "";

function ByComponent({
	header,
	exportHeader,
	divisor,
	rows,
}: Shown & { rows: ComponentRow[] }) {
	const columns = useMemo(
		() => [
			keyColumn<ComponentRow>({
				colId: "component",
				headerName: "Component",
				key: (row) => row.component,
			}),
			valueColumn<ComponentRow>({
				colId: "value",
				headerName: header,
				exportHeader,
				divisor,
				cell: (row) => row.total,
			}),
		],
		[header, exportHeader, divisor],
	);
	return <ValuesGrid columns={columns} rows={rows} rowId={componentOf} />;
}

interface TimestepRow {
	timestep: string;
	value: Cell | undefined;
}

const timestepOf = (row: TimestepRow) => row.timestep;

function Series({
	header,
	exportHeader,
	divisor,
	values,
	timesteps,
}: Shown & {
	values: readonly Cell[];
	timesteps: readonly string[];
}) {
	const columns = useMemo(
		() => [
			keyColumn<TimestepRow>({
				colId: "timestep",
				headerName: "Timestep",
				key: (row) => row.timestep,
			}),
			valueColumn<TimestepRow>({
				colId: "value",
				headerName: header,
				exportHeader,
				divisor,
				cell: (row) => row.value,
			}),
		],
		[header, exportHeader, divisor],
	);
	const rows = useMemo(
		() =>
			timesteps.map((timestep, index) => ({ timestep, value: values[index] })),
		[timesteps, values],
	);
	return <ValuesGrid columns={columns} rows={rows} rowId={timestepOf} />;
}

function ComponentSeries({
	header,
	exportHeader,
	divisor,
	value,
	timesteps,
}: Shown & {
	value: DerivedValueCells;
	timesteps: readonly string[];
}) {
	const components = value.rows.map((row) => row.component ?? "");
	const [picked, setChosen] = useState("");
	const chosen = components.includes(picked) ? picked : (components[0] ?? "");
	const row = value.rows.find((each) => (each.component ?? "") === chosen);
	return (
		<div className="flex flex-col gap-2">
			<Select
				value={chosen}
				items={components.map((component) => ({
					value: component,
					label: component,
				}))}
				onValueChange={(next) => next !== null && setChosen(next)}
			>
				<SelectTrigger aria-label="Component" className="w-fit min-w-48">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{components.map((component) => (
						<SelectItem key={component} value={component}>
							{component}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Series
				header={header}
				exportHeader={exportHeader}
				divisor={divisor}
				values={row?.values ?? NO_VALUES}
				timesteps={timesteps}
			/>
		</div>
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
