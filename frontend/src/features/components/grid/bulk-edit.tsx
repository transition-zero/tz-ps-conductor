import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { toast } from "sonner";
import type { CellRange, PastedCell } from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import type { DraftRow } from "../draft/draft";
import { isBool, isSet, type TypeSeries } from "./grid-fields";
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

// A name is never written, and is not listed. A deleted row is listed once.
export function planCells(
	cells: readonly PastedCell[],
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
	checkboxesOnly = false,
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
		} else if (checkboxesOnly && !isBool(field)) {
			skip("is not a checkbox");
		} else if (series[field.name]?.[row.key] !== undefined) {
			skip("is a series");
		} else if (isCurve(value)) {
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

const isCurve = (value: unknown) => typeof value === "object" && value !== null;

const isTicked = (row: DraftRow, field: FieldDescription) =>
	(isSet(row.body, field.name) ? row.body[field.name] : field.default) === true;

// "toggle" ticks every cell unless each checkbox it can change is already ticked.
export function tickCells(
	{ rowIds, colIds }: CellRange,
	rows: readonly DraftRow[],
	fields: readonly FieldDescription[],
	series: TypeSeries,
	mode: boolean | "toggle",
): PastedCell[] {
	const rowsByKey = new Map(rows.map((row) => [row.key, row]));
	const fieldsByName = new Map(fields.map((field) => [field.name, field]));
	const ticked =
		mode === "toggle"
			? !rowIds.every((rowId) => {
					const row = rowsByKey.get(rowId);
					return (
						row === undefined ||
						row.status === "deleted" ||
						colIds.every((colId) => {
							const field = fieldsByName.get(colId);
							return (
								field === undefined ||
								!isBool(field) ||
								series[field.name]?.[row.key] !== undefined ||
								isCurve(row.body[field.name]) ||
								isTicked(row, field)
							);
						})
					);
				})
			: mode;
	return rowIds.flatMap((rowId) =>
		colIds.map((colId) => ({ rowId, colId, text: String(ticked) })),
	);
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
