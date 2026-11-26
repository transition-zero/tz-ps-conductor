import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { holdsTimes, readSeriesTable, type TimeAxis } from "./fit";

export interface CellEdit {
	component: string;
	index: number;
	text: string;
}

export const PASTED_FILE_NAME = "clipboard.csv";

export const pastedFile = (text: string) =>
	new File([text], PASTED_FILE_NAME, { type: "text/csv" });

/**
 * A paste with a column of times is a series to read whole, not cells to write from the
 * focused one.
 */
export function isTimedPaste(text: string, axis: TimeAxis): boolean {
	const table = readSeriesTable(text);
	return "rows" in table && holdsTimes(table, axis);
}

/**
 * `shown` is undefined where a cell holds no valid value, so a paste repairs it; edits
 * go only where the paste changes a cell, so the draft marks only those.
 */
export function pastedEdits(
	component: string,
	pasted: readonly ExtendedFloat[],
	shown: readonly (ExtendedFloat | undefined)[],
): CellEdit[] {
	return pasted.flatMap((value, index) =>
		shown[index] === value ? [] : [{ component, index, text: String(value) }],
	);
}
