import { DownloadSimpleIcon } from "@phosphor-icons/react";
import type {
	CellValues,
	ConstraintResult,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import {
	formatCell,
	type ShapedColumn,
	ShapedGrid,
	writeCsv,
} from "#/features/runs/cells";
import { formatCount, plural } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { SheetHeader, SheetTitle } from "#/ui/components/sheet";

const NO_ROWS: CellValues["rows"] = [];

const rowsOf = (cells: ConstraintResult["dual"]) =>
	typeof cells === "object" && cells !== null ? cells.rows : NO_ROWS;

function cellsOf(dimensions: CellValues["dimensions"], count: number) {
	if (!dimensions.includes("components")) {
		return plural(count, "timestep");
	}
	return dimensions.includes("time")
		? plural(count, "cell")
		: plural(count, "component");
}

export function BindingSummary({ binding }: Pick<ConstraintResult, "binding">) {
	if (typeof binding === "boolean") {
		return binding ? "Yes" : "No";
	}
	if (binding.rows.length === 0) {
		return <span className="text-muted-foreground">Duals not stored</span>;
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

export function ConstraintCells({
	fileName,
	constraint: { name, value, slack, dual, binding },
	timesteps,
}: {
	fileName: string;
	constraint: ConstraintResult;
	timesteps: readonly string[];
}) {
	const columns = useMemo(
		(): ShapedColumn[] =>
			typeof binding === "boolean"
				? []
				: [
						{
							key: "value",
							headerName: "Value",
							exportHeader: "value",
							rows: rowsOf(value),
							format: (cell) => formatCell(cell),
						},
						{
							key: "slack",
							headerName: "Slack",
							exportHeader: "slack",
							rows: rowsOf(slack),
							format: (cell) => formatCell(cell),
						},
						{
							key: "dual",
							headerName: "Dual",
							exportHeader: "dual",
							rows: rowsOf(dual),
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
		[value, slack, dual, binding],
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
							fileName,
							new Blob([cellsCsv(binding, columns, timesteps)], {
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
					aria-label={name}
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
	columns: readonly ShapedColumn[],
	timesteps: readonly string[],
): string {
	const byComponent = binding.dimensions.includes("components");
	const overTime = binding.dimensions.includes("time");
	const rows = binding.rows.flatMap((row) => {
		const own = columns.map((column) =>
			column.rows.find((candidate) => candidate.component === row.component),
		);
		if (!overTime) {
			return [[row.component, ...own.map((found) => found?.total ?? null)]];
		}
		return timesteps.map((timestep, index) => [
			...(byComponent ? [row.component] : []),
			timestep,
			...own.map((found) => found?.values?.[index] ?? null),
		]);
	});
	return writeCsv(
		[
			...(byComponent ? ["component"] : []),
			...(overTime ? ["timestep"] : []),
			...columns.map((column) => column.exportHeader),
		],
		rows,
	);
}
