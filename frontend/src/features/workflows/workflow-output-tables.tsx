import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { PreviewTable } from "@tz-ps-conductor/sdk/generated/model/previewTable";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import { useMemo } from "react";
import { DataGrid, type DataGridColumn } from "@/components/data-grid";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { columnNumber, unboundedAsNumber } from "@/lib/format-number";

interface TableRow {
	name: string;
	label: string;
	size: string;
}

interface CellRow {
	id: string;
	cells: unknown[];
}

const PLAIN = { sortable: false, suppressMovable: true };

function WorkflowOutputTableRows({ table }: { table: PreviewTable }) {
	const { t, i18n } = useLingui();
	const columns = useMemo(
		() =>
			table.columns.map((name, at): DataGridColumn<CellRow> => {
				const values = table.rows.map((row) => unboundedAsNumber(row[at]));
				const isNumeric =
					values.length > 0 &&
					values.every((value) => typeof value === "number" || value === null);
				const number = columnNumber(
					i18n,
					values.filter((value) => typeof value === "number"),
				);
				return {
					...PLAIN,
					colId: `c${at}`,
					headerName: name,
					minWidth: 96,
					numeric: isNumeric,
					valueGetter: ({ data }) => unboundedAsNumber(data?.cells[at]) ?? null,
					valueFormatter: ({ value }) =>
						value === null || value === undefined
							? "—"
							: typeof value === "number"
								? number.format(value)
								: typeof value === "object"
									? JSON.stringify(value)
									: String(value),
				};
			}),
		[table, i18n],
	);
	const rows = useMemo(
		() => table.rows.map((cells, at) => ({ id: String(at), cells })),
		[table],
	);
	const first = i18n.number(table.rows.length);
	const all = i18n.number(table.row_count);
	return (
		<div className="grid gap-1.5">
			<DataGrid
				aria-label={table.name.replaceAll(".", " · ")}
				compact
				fitRows
				fitContent
				columns={columns}
				rows={rows}
				rowId={(row) => row.id}
			/>
			<p className="text-xs text-foreground-faint">
				{table.rows.length < table.row_count
					? t`First ${first} of ${all} rows`
					: plural(table.row_count, { one: "# row", other: "# rows" })}
			</p>
		</div>
	);
}

/** A step preview's tables as a list, and the first rows of the one opened. */
export function WorkflowOutputTables({
	id,
	preview,
}: {
	id: string;
	preview: StepPreview;
}) {
	const { t, i18n } = useLingui();
	const opened = useWorkflowPasses((state) =>
		state.openTable?.id === id ? state.openTable.table : undefined,
	);
	const openTableOf = useWorkflowPasses((state) => state.openTableOf);
	const columns = useMemo<DataGridColumn<TableRow>[]>(
		() => [
			{
				...PLAIN,
				field: "label",
				headerName: t`Table`,
				initialFlex: 3,
				minWidth: 160,
			},
			{
				...PLAIN,
				field: "size",
				headerName: t`Rows`,
				initialFlex: 2,
				minWidth: 120,
				cellClass: "text-foreground-secondary tabular-nums",
			},
		],
		[t],
	);
	const rows = useMemo(
		() =>
			preview.tables.map((table) => {
				const count = i18n.number(table.row_count);
				const width = i18n.number(table.columns.length);
				return {
					name: table.name,
					label: table.name.replaceAll(".", " · "),
					size: t`${count} × ${width}`,
				};
			}),
		[preview, i18n, t],
	);
	const open = preview.tables.find((table) => table.name === opened);
	return (
		<section className="grid gap-2">
			<h3 className="text-xs font-semibold tracking-wide text-foreground-secondary uppercase">
				{t`Tables`}
			</h3>
			<DataGrid
				aria-label={t`Tables`}
				compact
				fitRows
				columns={columns}
				rows={rows}
				rowId={(row) => row.name}
				onRowOpen={(row) => openTableOf(id, row.name)}
			/>
			{open !== undefined && <WorkflowOutputTableRows table={open} />}
		</section>
	);
}
