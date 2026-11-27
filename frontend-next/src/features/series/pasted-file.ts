import { holdsTimes, readSeriesTable, type TimeAxis } from "./fit";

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
