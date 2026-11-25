import type {
	CellValues,
	ConstraintResult,
} from "@tz-ps-conductor/sdk/generated/model";

export interface Figures {
	value: number | null;
	slack: number | null;
	dual: number | null;
	binding: boolean | null;
}

export interface ResultCell {
	component: string | null;
	timestep: string | null;
	figures: Figures;
}

export type ShownResult =
	| { kind: "one"; figures: Figures }
	| {
			kind: "cells";
			cells: readonly ResultCell[];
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

function cellOf(
	cells: ConstraintResult["value"],
	component: string | null,
	at: number | null,
): number | null {
	if (!isCells(cells)) return null;
	const row = cells.rows.find((each) => each.component === component);
	if (row === undefined) return null;
	return at === null ? row.total : (row.values?.[at] ?? null);
}

const least = (values: readonly (number | null)[]) => {
	const held = values.filter((value) => value !== null);
	return held.length === 0 ? null : Math.min(...held);
};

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
	const figuresAt = (component: string | null, at: number | null) => ({
		value: cellOf(result.value, component, at),
		slack: cellOf(result.slack, component, at),
		dual: cellOf(result.dual, component, at),
	});
	const cells = binding.rows.flatMap((row): ResultCell[] => {
		const component = byComponent ? row.component : null;
		if (row.values === null)
			return [
				{
					component,
					timestep: null,
					figures: {
						...figuresAt(row.component, null),
						binding: row.total === 1,
					},
				},
			];
		return row.values.flatMap((binds, at) =>
			binds === null
				? []
				: [
						{
							component,
							timestep: snapshots[at] ?? null,
							figures: {
								...figuresAt(row.component, at),
								binding: binds === 1,
							},
						},
					],
		);
	});
	return {
		kind: "cells",
		cells,
		binds: cells.filter((each) => each.figures.binding === true).length,
		slack: least(cells.map((each) => each.figures.slack)),
		dual: least(cells.map((each) => each.figures.dual)),
	};
}
