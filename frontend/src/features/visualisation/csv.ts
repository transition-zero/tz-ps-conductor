import Papa from "papaparse";
import { parseLabel } from "@/components/chart";
import { guardFormula } from "@/components/data-grid/formula-guard";
import type { DataTable } from "@/features/visualisation/utils";

// Not in utils.ts: the MCP chart view imports that file, and its one HTML file would
// then hold papaparse.
/** The Show data table as CSV: values unformatted, times in ISO 8601. */
export function dataCsv(table: DataTable, overTime: boolean): string {
	const iso = (label: string) =>
		parseLabel(label) === undefined ? label : label.replace(" ", "T");
	return Papa.unparse({
		fields: table.columns.map(guardFormula),
		data: table.rows.map(({ labels, values }) => [
			...labels.map((label, index) =>
				guardFormula(
					overTime && index === labels.length - 1 ? iso(label) : label,
				),
			),
			...values,
		]),
	});
}
