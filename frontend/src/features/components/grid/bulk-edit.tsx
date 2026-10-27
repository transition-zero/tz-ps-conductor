import { toast } from "sonner";
import type { CellRange, PastedCell } from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { DraftRow } from "../draft/draft";
import type { TypeSeries } from "./grid-fields";
import { parseValue } from "./values";

export interface CellWrite {
	row: DraftRow;
	field: string;
	value: unknown;
}

interface SkippedCells {
	key: string;
	field?: string;
	reason: string;
	cells: number;
}

export function rangeCells(range: CellRange, text: string): PastedCell[] {
	return range.rowIds.flatMap((rowId) =>
		range.colIds.map((colId) => ({ rowId, colId, text })),
	);
}

export function inRange(
	range: CellRange | undefined,
	key: string,
	field: string,
): range is CellRange {
	return range?.rowIds.includes(key) === true && range.colIds.includes(field);
}

// A name is never written, and is not listed. A deleted row is listed once.
export function planCells(
	cells: readonly PastedCell[],
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
): { writes: CellWrite[]; skipped: SkippedCells[] } {
	const rowsByKey = new Map(rows.map((row) => [row.key, row]));
	const fieldsByName = new Map(fields.map((field) => [field.name, field]));
	const writes: CellWrite[] = [];
	const skipped: SkippedCells[] = [];
	const deleted = new Map<string, SkippedCells>();
	for (const { rowId, colId, text } of cells) {
		const row = rowsByKey.get(rowId);
		const field = fieldsByName.get(colId);
		if (row === undefined || field === undefined) {
			continue;
		}
		const skip = (reason: string) =>
			skipped.push({
				key: row.key,
				field: field.display_name,
				reason,
				cells: 1,
			});
		const value = row.body[field.name];
		if (row.status === "deleted") {
			const listed = deleted.get(row.key);
			if (listed === undefined) {
				const entry = { key: row.key, reason: "Deleted", cells: 1 };
				deleted.set(row.key, entry);
				skipped.push(entry);
			} else {
				listed.cells++;
			}
		} else if (series[field.name]?.[row.key] !== undefined) {
			skip("is a series");
		} else if (typeof value === "object" && value !== null) {
			skip("is a curve");
		} else if (text.trim() === "" && field.required === true) {
			skip("is required");
		} else {
			const parsed = parseValue(field, text);
			if ("error" in parsed) {
				skipped.push({
					key: row.key,
					field: `${field.display_name}:`,
					reason: parsed.error,
					cells: 1,
				});
			} else {
				writes.push({ row, field: field.name, value: parsed.value });
			}
		}
	}
	return { writes, skipped };
}

const LISTED = 8;

export function toastSkipped(skipped: readonly SkippedCells[]) {
	if (skipped.length === 0) {
		return;
	}
	const cells = skipped.reduce((sum, entry) => sum + entry.cells, 0);
	const more = skipped.length - LISTED;
	toast.warning(`${plural(cells, "cell")} not written.`, {
		description: (
			<ul aria-label="Not written" className="flex flex-col gap-0.5">
				{skipped.slice(0, LISTED).map(({ key, field, reason }) => (
					<li key={`${key}/${field}`} className="flex gap-1">
						<span className="shrink-0 font-mono">{key}</span>
						<span className="text-muted-foreground">
							{field === undefined ? reason : `${field} ${reason}`}
						</span>
					</li>
				))}
				{more > 0 && <li>and {more} more</li>}
			</ul>
		),
	});
}
