import type {
	CellRow,
	CellValues,
	ConstraintResult,
} from "@tz-ps-conductor/sdk/generated/model";
import Papa from "papaparse";
import { guardFormula } from "@/components/data-grid/formula-guard";

export interface Figures {
	value: number | null;
	slack: number | null;
	dual: number | null;
	binding: boolean | null;
}

export interface ResultCell {
	component: string | null;
	componentType: string | null;
	// Whether a component of another type shares the name, so the type tells them apart.
	sharedName: boolean;
	timestep: string | null;
	figures: Figures;
}

export type ShownResult =
	| { kind: "one"; figures: Figures }
	| {
			kind: "cells";
			cells: readonly ResultCell[];
			// What the solve wrote, every timestep in place, for the cells' CSV.
			source: ConstraintResult & { binding: CellValues };
			snapshots: readonly string[];
			byComponent: boolean;
			overTime: boolean;
			binds: number;
			slack: number | null;
			dual: number | null;
	  }
	| { kind: "not-stored" }
	// Why a constraint the solve held has no result, as the server words it.
	| { kind: "note"; text: string };

const isCells = (value: unknown): value is CellValues =>
	typeof value === "object" && value !== null;

const asNumber = (value: ConstraintResult["value"]) =>
	typeof value === "number" ? value : null;

// A component is named within its type, so two types may share a name.
const rowKey = (row: Pick<CellRow, "component_type" | "component">) =>
	`${row.component_type ?? ""}\u0000${row.component ?? ""}`;

function rowsByKey(cells: ConstraintResult["value"]) {
	return new Map(
		isCells(cells) ? cells.rows.map((row) => [rowKey(row), row]) : [],
	);
}

const cellAt = (row: CellRow | undefined, at: number | null) =>
	row === undefined
		? null
		: at === null
			? row.total
			: (row.values?.[at] ?? null);

// A loop, not Math.min(...values): a result can hold more values than a call takes
// arguments.
function least(values: Iterable<number | null>): number | null {
	let found: number | null = null;
	for (const value of values)
		if (value !== null && (found === null || value < found)) found = value;
	return found;
}

/**
 * What a constraint's row shows of its result: its figures, or for one with a row per
 * cell, each cell the solve held a row for, in the binding's order.
 */
export function shownResult(
	result: ConstraintResult,
	snapshots: readonly string[],
): ShownResult {
	const { binding } = result;
	if (!isCells(binding))
		return {
			kind: "one",
			figures: {
				value: asNumber(result.value),
				slack: asNumber(result.slack),
				dual: asNumber(result.dual),
				binding,
			},
		};
	if (binding.rows.length === 0) return { kind: "not-stored" };
	const byComponent = binding.dimensions.includes("components");
	const values = rowsByKey(result.value);
	const slacks = rowsByKey(result.slack);
	const duals = rowsByKey(result.dual);
	const typesOf = new Map<string, Set<string | null>>();
	for (const row of binding.rows) {
		const types = typesOf.get(row.component ?? "") ?? new Set();
		types.add(row.component_type);
		typesOf.set(row.component ?? "", types);
	}
	const cells: ResultCell[] = [];
	for (const row of binding.rows) {
		const own = {
			componentType: byComponent ? row.component_type : null,
			sharedName:
				byComponent && (typesOf.get(row.component ?? "")?.size ?? 0) > 1,
		};
		const key = rowKey(row);
		const component = byComponent ? row.component : null;
		const figuresAt = (at: number | null, binds: number) => ({
			value: cellAt(values.get(key), at),
			slack: cellAt(slacks.get(key), at),
			dual: cellAt(duals.get(key), at),
			binding: binds === 1,
		});
		if (row.values === null) {
			cells.push({
				component,
				...own,
				timestep: null,
				figures: figuresAt(null, row.total),
			});
			continue;
		}
		row.values.forEach((binds, at) => {
			if (binds !== null)
				cells.push({
					component,
					...own,
					timestep: snapshots[at] ?? null,
					figures: figuresAt(at, binds),
				});
		});
	}
	return {
		kind: "cells",
		cells,
		source: { ...result, binding },
		snapshots,
		byComponent,
		overTime: binding.dimensions.includes("time"),
		binds: cells.filter((each) => each.figures.binding === true).length,
		slack: least(cells.map((each) => each.figures.slack)),
		dual: least(cells.map((each) => each.figures.dual)),
	};
}

const csvNumber = (value: number | null | undefined) =>
	value === null || value === undefined ? "" : String(value);

/**
 * Every cell of a per-cell constraint as CSV, as `frontend/` writes it: a line per
 * component and, over time, per timestep, a cell the solve held no row for left empty,
 * and binding as 1 or 0.
 */
export function cellsCsv(
	result: Extract<ShownResult, { kind: "cells" }>,
): string {
	const { source, snapshots, byComponent, overTime } = result;
	const shaped = [source.value, source.slack, source.dual, source.binding].map(
		rowsByKey,
	);
	const data = source.binding.rows.flatMap((row) => {
		const key = rowKey(row);
		const own = shaped.map((rows) => rows.get(key));
		const component = byComponent
			? [
					guardFormula(row.component_type ?? ""),
					guardFormula(row.component ?? ""),
				]
			: [];
		if (!overTime)
			return [[...component, ...own.map((each) => csvNumber(each?.total))]];
		return snapshots.map((timestep, at) => [
			...component,
			guardFormula(timestep),
			...own.map((each) => csvNumber(each?.values?.[at])),
		]);
	});
	return Papa.unparse({
		fields: [
			...(byComponent ? ["component_type", "component"] : []),
			...(overTime ? ["timestep"] : []),
			"value",
			"slack",
			"dual",
			"binding",
		],
		data,
	});
}
