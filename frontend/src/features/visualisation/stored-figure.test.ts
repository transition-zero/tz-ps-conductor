import type {
	FigureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { findStoredFigure } from "@/features/visualisation/stored-figure";

const HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

const FIGURE = {
	name: "capacity",
	expression: "Generator.p_nom",
	unit: "MW",
	is_result_figure: false,
	group_by: "carrier",
	aggregate: "sum",
	hash: HASH,
	component_tokens: ["generators"],
} as unknown as FigureDescription;

/** A scalar figure carries no rows, so its stored object holds `rows: null`. */
const SCALAR = { ...FIGURE, group_by: null } as unknown as FigureDescription;

function buildNetwork(held: string | number | boolean): Network {
	return {
		metadata: { [`figure:${FIGURE.name}`]: held },
	} as unknown as Network;
}

function store(held: Record<string, unknown>): Network {
	return buildNetwork(JSON.stringify({ hash: HASH, ...held }));
}

test("a figure under this release's hash reads as the version's own", () => {
	const found = findStoredFigure(
		store({ value: 7.5, held_cells: 3, rows: null }),
		SCALAR,
	);

	expect(found).toEqual({
		value: 7.5,
		heldCells: 3,
		rows: null,
		otherRows: null,
		isFillable: false,
	});
});

test("a figure under another hash reads as absent", () => {
	// A payload this release reads in every other way, so only the hash can refuse it.
	const held = buildNetwork(
		JSON.stringify({
			value: 7.5,
			held_cells: 3,
			hash: "another",
			rows: [{ key: "wind", value: 7.5 }],
		}),
	);

	expect(findStoredFigure(held, FIGURE)).toBeNull();
});

test("a grouped figure carries its rows and what the cap dropped", () => {
	const found = findStoredFigure(
		store({
			value: 10,
			held_cells: 2,
			rows: [
				{ key: "wind", value: 6 },
				{ key: null, value: 4 },
			],
			other_rows: { count: 2, value: 1.5 },
		}),
		FIGURE,
	);

	expect(found?.rows).toEqual([
		{ key: "wind", value: 6 },
		{ key: null, value: 4 },
	]);
	expect(found?.otherRows).toEqual({ count: 2, value: 1.5 });
});

test.each([
	["text that is not JSON", buildNetwork("{")],
	["a value this release cannot read", store({ value: "7.5", held_cells: 1 })],
	[
		"a held count that is not a whole number",
		store({ value: 1, held_cells: 1.5 }),
	],
	[
		"an infinite value",
		buildNetwork(`{"value":1e400,"held_cells":1,"hash":"${HASH}"}`),
	],
	[
		"rows that are not a list",
		store({ value: 1, held_cells: 1, rows: { wind: 6 } }),
	],
	[
		"a row with no number",
		store({ value: 1, held_cells: 1, rows: [{ key: "wind" }] }),
	],
	[
		"a dropped count that is not whole",
		store({
			value: 1,
			held_cells: 1,
			rows: [],
			other_rows: { count: 1.5, value: 1 },
		}),
	],
	["a metadata value that is not text", buildNetwork(7.5)],
	[
		"a row key this release cannot read",
		store({
			value: 1,
			held_cells: 1,
			rows: [{ key: { name: "wind" }, value: 6 }],
		}),
	],
	[
		"a grouped figure that answers a number but carries no rows",
		store({ value: 1, held_cells: 1, rows: null }),
	],
])("%s reads as absent, never as a figure holding nothing", (_name, held) => {
	expect(findStoredFigure(held, FIGURE)).toBeNull();
});

test("a grouped figure the write refused stays readable, and carries no rows", () => {
	const found = findStoredFigure(
		store({ value: null, held_cells: 0, rows: null }),
		FIGURE,
	);

	expect(found).toEqual({
		value: null,
		heldCells: 0,
		rows: null,
		otherRows: null,
		isFillable: false,
	});
});

test("a figure the write could not read reads as one the filling job still answers", () => {
	const found = findStoredFigure(
		store({ value: null, held_cells: 0, rows: null, fillable: true }),
		FIGURE,
	);

	expect(found?.isFillable).toBe(true);
});

test("a figure with no held cell carries the count that tells it from a true zero", () => {
	const empty = findStoredFigure(store({ value: 0, held_cells: 0 }), SCALAR);
	const zero = findStoredFigure(store({ value: 0, held_cells: 4 }), SCALAR);

	expect(empty?.heldCells).toBe(0);
	expect(zero?.heldCells).toBe(4);
});
