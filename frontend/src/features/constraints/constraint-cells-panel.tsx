import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "@/components/data-grid";
import { TooltipButton } from "@/components/tooltip-button";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { RESULT_FIGURES } from "@/features/constraints/constants";
import { resultFigureHints } from "@/features/constraints/constraint-fields";
import {
	cellsCsv,
	type ResultCell,
	type ShownResult,
} from "@/features/constraints/constraint-results";
import { GlobalConstraintFigure } from "@/features/constraints/global-constraint-figure";
import type { DraftRow } from "@/features/drafts/draft";
import { trackGrid } from "@/features/product-tips/grid-usage";
import { track } from "@/features/product-tips/track";
import { saveFile } from "@/lib/save-file";
import { Download } from "@/ui/icons";

interface CellRow {
	id: string;
	cell: ResultCell;
}

export interface ConstraintCellsPanelProps {
	network: string;
	row: DraftRow;
	result: Extract<ShownResult, { kind: "cells" }>;
	headingId: string;
	onClose: () => void;
}

export function ConstraintCellsPanel({
	network,
	row,
	result,
	headingId,
	onClose,
}: ConstraintCellsPanelProps) {
	const { t } = useLingui();
	const name = row.key;
	const rows = useMemo(
		() => result.cells.map((cell, at): CellRow => ({ id: String(at), cell })),
		[result],
	);
	const columns = useMemo((): DataGridColumn<CellRow>[] => {
		const label = ({
			component,
			componentType,
			sharedName,
			timestep,
		}: ResultCell) => {
			const shown =
				sharedName && component !== null && componentType !== null
					? t`${component} (${componentType})`
					: component;
			return shown !== null && timestep !== null
				? t`${shown} · ${timestep}`
				: (shown ?? timestep ?? "");
		};
		const hints = resultFigureHints();
		return [
			{
				colId: "cell",
				headerName:
					result.byComponent && result.overTime
						? t`Component · timestep`
						: result.byComponent
							? t`Component`
							: result.overTime
								? t`Timestep`
								: t`Cell`,
				valueGetter: ({ data }) =>
					data === undefined ? null : label(data.cell),
				filter: "text",
				flex: 1,
				minWidth: 140,
			},
			...RESULT_FIGURES.map(
				(field): DataGridColumn<CellRow> => ({
					colId: field,
					headerName: field,
					headerHint: hints[field],
					valueGetter: ({ data }) => {
						const figure = data?.cell.figures[field] ?? null;
						if (typeof figure !== "boolean") return figure;
						return figure ? t`Yes` : t`No`;
					},
					cellRenderer: ({ data }: DataGridCellProps<CellRow>) => (
						<GlobalConstraintFigure
							figure={data?.cell.figures[field] ?? null}
						/>
					),
					// A spreadsheet reads 1 and 0, as Export cells writes binding.
					exportValue: ({ cell }) => {
						const figure = cell.figures[field];
						return typeof figure === "boolean" ? (figure ? 1 : 0) : figure;
					},
					filter: field === "binding" ? "text" : "number",
					numeric: field !== "binding",
					initialWidth: 88,
					minWidth: 64,
				}),
			),
		];
	}, [t, result]);
	const exportCells = () => {
		saveFile(
			`${network}-${name}.csv`,
			new Blob([cellsCsv(result)], { type: "text/csv" }),
		);
		track("results_exported", { what: "constraint_results" });
	};
	return (
		<>
			<PanelHeader
				glyph="constraint"
				title={name}
				subtitle={plural(result.cells.length, {
					one: "# cell",
					other: "# cells",
				})}
				headingId={headingId}
				onClose={onClose}
				actions={
					<TooltipButton
						type="button"
						variant="ghost"
						size="icon-sm"
						label={t`Export cells`}
						side="bottom"
						onClick={exportCells}
					>
						<Download />
					</TooltipButton>
				}
			/>
			<DataGrid<CellRow>
				onUsage={trackGrid("constraint_cells")}
				aria-label={t`Cells of ${name}`}
				look="sheet"
				framed={false}
				columns={columns}
				rows={rows}
				rowId={({ id }) => id}
				cellRange
			/>
		</>
	);
}
