import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { createContext, useContext } from "react";
import { TextEditor } from "#/features/components/grid/editors";
import {
	type CellRange,
	cellsOf,
	type DataGridCellProps,
	type DataGridEditorProps,
	type PastedCell,
} from "#/lib/data-grid";
import { toDegrees } from "#/lib/display-unit";
import { formatNumber } from "#/lib/format-number";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { readValue } from "./csv";
import type { SeriesCells } from "./series-draft";

export type CellState = "held" | "fallback" | "empty" | "edited" | "invalid";

export interface Cell {
	text: string;
	state: CellState;
	radians?: string;
}

export interface TimestepRow {
	index: number;
	label: string;
	cells: Record<string, Cell>;
}

export interface Column {
	component: string;
	held: readonly ExtendedFloat[] | undefined;
	fallback: ExtendedFloat | undefined;
	degrees?: boolean;
}

export const CELL_CLASSES: Record<CellState, string | undefined> = {
	held: undefined,
	fallback: "text-muted-foreground",
	empty: undefined,
	edited: "bg-warning-accent/15! font-semibold",
	invalid:
		"bg-destructive/15! font-semibold text-destructive ring-1 ring-destructive ring-inset",
};

function cellOf(
	{ held, fallback, degrees }: Column,
	index: number,
	edited: string | undefined,
): Cell {
	if (edited !== undefined) {
		return {
			text: edited,
			state: readValue(edited) === undefined ? "invalid" : "edited",
		};
	}
	const value = held?.[index];
	if (value !== undefined) {
		return degrees === true && typeof value === "number"
			? {
					text: String(toDegrees(value)),
					state: "held",
					radians: String(value),
				}
			: { text: String(value), state: "held" };
	}
	return fallback === undefined
		? { text: "", state: "empty" }
		: { text: String(fallback), state: "fallback" };
}

export function timestepRows(
	labels: readonly string[],
	columns: readonly Column[],
	edits: Readonly<Record<string, SeriesCells>>,
): TimestepRow[] {
	return labels.map((label, index) => ({
		index,
		label,
		cells: Object.fromEntries(
			columns.map((column) => [
				column.component,
				cellOf(column, index, edits[column.component]?.[index]),
			]),
		),
	}));
}

function shownText({ text, state }: Cell): string {
	const value = Number(text);
	return state !== "invalid" && text !== "" && Number.isFinite(value)
		? formatNumber(value)
		: text;
}

export function ValueCell({ data, colDef }: DataGridCellProps<TimestepRow>) {
	const cell =
		colDef?.colId === undefined ? undefined : data?.cells[colDef.colId];
	const shown = cell === undefined ? undefined : shownText(cell);
	if (cell?.radians === undefined) {
		return (
			<span aria-invalid={cell?.state === "invalid" || undefined}>{shown}</span>
		);
	}
	return (
		<Tooltip>
			<TooltipTrigger render={<span />}>{shown}</TooltipTrigger>
			<TooltipContent>{`${formatNumber(Number(cell.radians))} radians`}</TooltipContent>
		</Tooltip>
	);
}

export const rowId = (row: TimestepRow) => String(row.index);

export const SeriesEditContext = createContext<
	| { write: (cells: readonly PastedCell[]) => void; names: readonly string[] }
	| undefined
>(undefined);

export function SeriesCellEditor({
	row,
	colId,
	close,
	cell,
	range,
	typed,
}: DataGridEditorProps<TimestepRow>) {
	const scope = useContext(SeriesEditContext);
	if (scope === undefined) {
		throw new Error("A series cell editor renders inside SeriesEditContext.");
	}
	const { write, names } = scope;
	const edit = (text: string) =>
		write([{ rowId: String(row.index), colId, text }]);
	return (
		<TextEditor
			label={`${colId} at ${row.label}`}
			initial={row.cells[colId]?.text ?? ""}
			typed={typed}
			numeric
			cell={cell}
			check={(text) => ({ value: text })}
			onCommit={(text) => edit(String(text))}
			onCommitAll={(text) => {
				const values = valueColumns(range, names);
				if (values === undefined) {
					edit(text);
				} else {
					write(cellsOf(values, () => text));
				}
			}}
			close={close}
		/>
	);
}

export function valueColumns(
	range: CellRange | undefined,
	components: readonly string[],
): CellRange | undefined {
	const colIds =
		range?.colIds.filter((colId) => components.includes(colId)) ?? [];
	return range === undefined || colIds.length === 0
		? undefined
		: { rowIds: range.rowIds, colIds };
}

// The saved values with every cell that reads as a number replaced. A cell that does
// not stays as saved, so the chart and the statistics never count a half-typed value.
export function withEditedValues(
	saved: readonly ExtendedFloat[],
	cells: SeriesCells,
): ExtendedFloat[] {
	const values = [...saved];
	for (const [key, text] of Object.entries(cells)) {
		const index = Number(key);
		const value = readValue(text);
		if (value !== undefined && index >= 0 && index < values.length) {
			values[index] = value;
		}
	}
	return values;
}
