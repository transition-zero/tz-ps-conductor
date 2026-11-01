import { WarningCircleIcon } from "@phosphor-icons/react";
import {
	UndoButton,
	type UndoHistory,
} from "#/features/components/undo-history";
import { Mono } from "#/features/networks/time-axis-fields";
import type { CellRange } from "#/lib/data-grid";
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

export function RangeTools({
	range,
	history,
	onSet,
	onFillDown,
}: {
	range: CellRange | undefined;
	history: UndoHistory;
	onSet: (range: CellRange) => void;
	onFillDown: (range: CellRange) => void;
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
				onClick={() => range && onSet(range)}
			>
				Set selected cells
			</Button>
			<Button
				variant="outline"
				size="sm"
				disabled={range === undefined || range.rowIds.length < 2}
				onClick={() => range && onFillDown(range)}
			>
				Fill down
			</Button>
			<UndoButton history={history} />
			<span className="ms-auto text-muted-foreground text-xs">
				{selected > 0 && `${plural(selected, "cell")} selected`}
			</span>
		</div>
	);
}
