import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { capabilitiesQueryOptions } from "#/features/capabilities/capabilities";
import { readProblem } from "#/features/forms/problem";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import type { DataGridCellProps, DataGridColumn } from "#/lib/data-grid";
import { formatCount, plural } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import type { CellValues, ConstraintResult } from "#/sdk/generated/model";
import { getGetNetworkResultsQueryOptions } from "#/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "#/sdk/generated/registry/registry";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import {
	formatCell,
	keyColumn,
	type ShapedColumn,
	ShapedGrid,
	ValuesGrid,
	valueColumn,
	writeCsv,
} from "./cells";

const GLOBAL_CONSTRAINTS = "global_constraints";

const constraintName = (constraint: ConstraintResult) => constraint.name;

const hasCells = ({ binding }: ConstraintResult) =>
	typeof binding !== "boolean";

const hasStoredCells = (constraint: ConstraintResult) =>
	typeof constraint.binding !== "boolean" && constraint.binding.rows.length > 0;

export function RunConstraints({
	runId,
	solved,
}: {
	runId: string;
	solved: VersionRef;
}) {
	const results = useQuery(
		getGetNetworkResultsQueryOptions(solved.project, solved.network, {
			version: solved.version,
			series: false,
		}),
	);
	const {
		data: { run_measures: runValues },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	const [open, setOpen] = useState<ConstraintResult>();
	if (results.error !== null) {
		return (
			<Alert variant="destructive">
				<AlertDescription>
					{readProblem(results.error)?.detail ??
						"Could not read the constraints."}
				</AlertDescription>
			</Alert>
		);
	}
	if (results.data === undefined) {
		return null;
	}
	const { constraints = [], snapshots, outputs } = results.data;
	const mu = outputs[GLOBAL_CONSTRAINTS]?.mu ?? {};
	if (constraints.length === 0 && Object.keys(mu).length === 0) {
		return <p className="text-muted-foreground text-sm">No constraints.</p>;
	}
	return (
		<div className="flex flex-col gap-4">
			{constraints.length > 0 && (
				<PageSection title="Constraints">
					{!runValues.is_available && constraints.some(hasCells) && (
						<p className="text-muted-foreground text-sm">{runValues.detail}</p>
					)}
					<ConstraintsGrid
						constraints={constraints}
						cellsKept={runValues.is_available}
						onOpen={setOpen}
					/>
				</PageSection>
			)}
			{Object.keys(mu).length > 0 && (
				<GlobalConstraints solved={solved} mu={mu} />
			)}
			<Sheet
				open={open !== undefined}
				onOpenChange={(next) => !next && setOpen(undefined)}
			>
				<SheetContent className="gap-3 data-[side=right]:sm:max-w-xl">
					{open !== undefined && (
						<ConstraintCells
							runId={runId}
							constraint={open}
							timesteps={snapshots}
						/>
					)}
				</SheetContent>
			</Sheet>
		</div>
	);
}

function ConstraintsGrid({
	constraints,
	cellsKept,
	onOpen,
}: {
	constraints: ConstraintResult[];
	cellsKept: boolean;
	onOpen: (constraint: ConstraintResult) => void;
}) {
	const columns = useMemo(
		(): DataGridColumn<ConstraintResult>[] => [
			{
				...keyColumn<ConstraintResult>({
					colId: "name",
					headerName: "Name",
					key: constraintName,
				}),
				cellClass: "font-mono",
			},
			valueColumn<ConstraintResult>({
				colId: "dual",
				headerName: "Dual",
				exportHeader: "dual",
				cell: ({ dual }) => (typeof dual === "number" ? dual : null),
			}),
			{
				colId: "binding",
				headerName: "Binding",
				sortable: false,
				flex: 1,
				minWidth: 220,
				cellRenderer: ({ data }: DataGridCellProps<ConstraintResult>) =>
					data !== undefined && <BindingSummary binding={data.binding} />,
			},
			{
				colId: "cells",
				headerName: "Cells",
				sortable: false,
				width: 110,
				cellRenderer: ({ data }: DataGridCellProps<ConstraintResult>) =>
					cellsKept &&
					data !== undefined &&
					hasStoredCells(data) && (
						<Button variant="outline" size="sm" onClick={() => onOpen(data)}>
							Cells
						</Button>
					),
			},
		],
		[cellsKept, onOpen],
	);
	return (
		<ValuesGrid columns={columns} rows={constraints} rowId={constraintName} />
	);
}

function cellsOf(dimensions: CellValues["dimensions"], count: number) {
	if (!dimensions.includes("components")) {
		return plural(count, "timestep");
	}
	return dimensions.includes("time")
		? plural(count, "cell")
		: plural(count, "component");
}

function BindingSummary({ binding }: Pick<ConstraintResult, "binding">) {
	if (typeof binding === "boolean") {
		return binding && <Badge variant="secondary">Binding</Badge>;
	}
	if (binding.rows.length === 0) {
		return (
			<span className="text-muted-foreground text-sm">Duals not stored</span>
		);
	}
	const binds = binding.rows.reduce((sum, row) => sum + row.total, 0);
	const cells = binding.rows.reduce(
		(sum, row) =>
			sum + (row.values?.filter((value) => value !== null).length ?? 1),
		0,
	);
	return (
		<Badge variant={binds === 0 ? "outline" : "secondary"}>
			Binding in {formatCount(binds)} of {cellsOf(binding.dimensions, cells)}
		</Badge>
	);
}

const formatBinding = (cell: unknown) =>
	cell === null || cell === undefined
		? formatCell(cell)
		: cell === 1
			? "Binding"
			: "";

const NO_ROWS: CellValues["rows"] = [];

function ConstraintCells({
	runId,
	constraint: { name, dual, binding },
	timesteps,
}: {
	runId: string;
	constraint: ConstraintResult;
	timesteps: readonly string[];
}) {
	const duals = typeof dual === "object" && dual !== null ? dual.rows : NO_ROWS;
	const columns = useMemo(
		(): ShapedColumn[] =>
			typeof binding === "boolean"
				? []
				: [
						{
							key: "dual",
							headerName: "Dual",
							exportHeader: "dual",
							rows: duals,
							format: (cell) => formatCell(cell),
						},
						{
							key: "binding",
							headerName: "Binding",
							exportHeader: "binding",
							rows: binding.rows,
							format: formatBinding,
						},
					],
		[duals, binding],
	);
	if (typeof binding === "boolean") {
		return null;
	}
	return (
		<>
			<SheetHeader className="flex-row items-center justify-between gap-3 pe-12">
				<SheetTitle className="font-mono">{name}</SheetTitle>
				<Button
					variant="outline"
					size="sm"
					onClick={() =>
						saveFile(
							`run-${runId}-${name}.csv`,
							new Blob([cellsCsv(binding, duals, timesteps)], {
								type: "text/csv",
							}),
						)
					}
				>
					<DownloadSimpleIcon data-icon="inline-start" />
					Download CSV
				</Button>
			</SheetHeader>
			<div className="min-h-0 overflow-auto px-4 pb-4">
				<ShapedGrid
					dimensions={binding.dimensions}
					timesteps={timesteps}
					columns={columns}
				/>
			</div>
		</>
	);
}

function cellsCsv(
	binding: CellValues,
	duals: CellValues["rows"],
	timesteps: readonly string[],
): string {
	const byComponent = binding.dimensions.includes("components");
	const overTime = binding.dimensions.includes("time");
	const dualOf = (component: string | null) =>
		duals.find((row) => row.component === component);
	const rows = binding.rows.flatMap((row) => {
		const dualRow = dualOf(row.component);
		if (!overTime) {
			return [[row.component, dualRow?.total ?? null, row.total]];
		}
		return timesteps.map((timestep, index) => [
			...(byComponent ? [row.component] : []),
			timestep,
			dualRow?.values?.[index] ?? null,
			row.values?.[index] ?? null,
		]);
	});
	return writeCsv(
		[
			...(byComponent ? ["component"] : []),
			...(overTime ? ["timestep"] : []),
			"dual",
			"binding",
		],
		rows,
	);
}

interface GlobalRow {
	name: string;
	dual: number | null;
}

const globalName = (row: GlobalRow) => row.name;

function GlobalConstraints({
	solved,
	mu,
}: {
	solved: VersionRef;
	mu: Record<string, number | number[]>;
}) {
	const network = useQuery(versionBodyQueryOptions(solved));
	const framework = network.data?.framework;
	const type = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(
			framework ?? "",
			GLOBAL_CONSTRAINTS,
		),
		enabled: framework !== undefined,
	});
	const unit = type.data?.fields.find(({ name }) => name === "mu")?.unit;
	const rows = useMemo(
		() =>
			Object.entries(mu).map(([name, value]) => ({
				name,
				dual: typeof value === "number" ? value : null,
			})),
		[mu],
	);
	const columns = useMemo(
		(): DataGridColumn<GlobalRow>[] => [
			{
				...keyColumn<GlobalRow>({
					colId: "name",
					headerName: "Name",
					key: globalName,
				}),
				cellClass: "font-mono",
			},
			valueColumn<GlobalRow>({
				colId: "dual",
				headerName: "Dual",
				headerSubtitle: unit ?? undefined,
				exportHeader: unit == null ? "dual" : `dual [${unit}]`,
				cell: (row) => row.dual,
			}),
		],
		[unit],
	);
	return (
		<PageSection title="Global constraints">
			<ValuesGrid columns={columns} rows={rows} rowId={globalName} />
		</PageSection>
	);
}
