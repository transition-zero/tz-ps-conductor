import {
	ClipboardTextIcon,
	CopyIcon,
	WarningCircleIcon,
} from "@phosphor-icons/react";
import type { RefObject } from "react";
import {
	UndoButton,
	type UndoHistory,
} from "#/features/components/undo-history";
import { Mono } from "#/features/networks/time-axis-fields";
import { type CellRange, COMMAND, type DataGridHandle } from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import type { BadCell } from "./series-draft";

export function CellProblems({
	cells,
	labels,
	elsewhere,
	onGoTo,
}: {
	cells: readonly BadCell[];
	labels: readonly string[];
	// Cells that are not numbers in the draft's other series.
	elsewhere: number;
	onGoTo: (cell: BadCell) => void;
}) {
	const [first] = cells;
	if (first === undefined && elsewhere === 0) {
		return null;
	}
	const count = cells.length + elsewhere;
	return (
		<Alert variant="destructive">
			<WarningCircleIcon weight="fill" />
			<AlertTitle>
				{count === 1
					? "1 cell is not a number"
					: `${plural(count, "cell")} are not numbers`}
			</AlertTitle>
			<AlertDescription>
				{first !== undefined && (
					<>
						{first.component} at <Mono>{labels[first.index] ?? ""}</Mono>: “
						{first.text}”.{" "}
					</>
				)}
				{elsewhere > 0 &&
					`${plural(elsewhere, "cell")} in other series of the draft. `}
				Save stays off until {count === 1 ? "it is" : "they are"} fixed.
			</AlertDescription>
			{first !== undefined && (
				<AlertAction>
					<Button variant="outline" size="sm" onClick={() => onGoTo(first)}>
						Go to
					</Button>
				</AlertAction>
			)}
		</Alert>
	);
}

interface RangeEditing {
	history: UndoHistory;
	onSet: (range: CellRange) => void;
	onFillDown: (range: CellRange) => void;
}

export function RangeTools({
	range,
	grid,
	editing,
}: {
	range: CellRange | undefined;
	grid: RefObject<DataGridHandle | null>;
	// Left out for a read-only grid, which offers only Copy.
	editing?: RangeEditing;
}) {
	const selected =
		range === undefined ? 0 : range.rowIds.length * range.colIds.length;
	return (
		<div
			role="toolbar"
			aria-label="Range tools"
			className="flex flex-wrap items-center gap-2"
		>
			<Button
				variant="outline"
				size="sm"
				disabled={range === undefined}
				title={`${COMMAND}C`}
				onClick={() => grid.current?.copy(false)}
			>
				<CopyIcon data-icon="inline-start" />
				Copy
			</Button>
			{editing !== undefined && (
				<>
					<Button
						variant="outline"
						size="sm"
						disabled={range === undefined}
						title={`${COMMAND}V`}
						onClick={() => void grid.current?.paste()}
					>
						<ClipboardTextIcon data-icon="inline-start" />
						Paste
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={range === undefined}
						onClick={() => range && editing.onSet(range)}
					>
						Set selected cells
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={range === undefined || range.rowIds.length < 2}
						onClick={() => range && editing.onFillDown(range)}
					>
						Fill down
					</Button>
					<UndoButton history={editing.history} />
				</>
			)}
			<span className="ms-auto text-muted-foreground text-xs">
				{selected > 0 && `${plural(selected, "cell")} selected`}
			</span>
		</div>
	);
}
