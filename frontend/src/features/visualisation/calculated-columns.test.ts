import { expect, test } from "vitest";
import {
	calculate,
	parseCalculated,
	usersOf,
} from "@/features/visualisation/calculated-columns";
import type { TableColumn } from "@/features/visualisation/model";

const column = (id: string, name: string, inputs?: string[]): TableColumn => ({
	id,
	name,
	expression: inputs ? "#1" : `Generator.${id}`,
	unit: null,
	...(inputs && { inputs }),
});

const COLUMNS = [
	column("energy", "Energy"),
	column("capacity", "Capacity"),
	column("twin-a", "Twin"),
	column("twin-b", "Twin"),
	column("ratio", "Ratio", ["energy"]),
];

test("calculate keeps precedence, brackets and unary minus", () => {
	expect(calculate("#1 * 1000 / (#2 * 8760)", [61_400, 20_200])).toBeCloseTo(
		0.347,
		3,
	);
	expect(calculate("-#1 + 2 * 3", [1])).toBe(5);
	expect(calculate("1e3 - .5", [])).toBe(999.5);
});

test("calculate answers null for a missing input, a zero divisor and text it cannot read", () => {
	expect(calculate("#1 + 1", [null])).toBeNull();
	expect(calculate("#1 / #2", [1, 0])).toBeNull();
	expect(calculate("#1 +", [1])).toBeNull();
	expect(calculate("#3", [1])).toBeNull();
});

test("parseCalculated stores each named column once, as #n in the order first named", () => {
	expect(
		parseCalculated(
			"[Energy] * 1000 / ([Capacity] * 8760 + [Energy])",
			COLUMNS,
		),
	).toEqual({
		expression: "#1 * 1000 / ( #2 * 8760 + #1 )",
		inputs: ["energy", "capacity"],
	});
});

test("parseCalculated refuses an unknown, shared or calculated name, no column, and bad syntax", () => {
	expect(parseCalculated("[Cost] * 2", COLUMNS)).toEqual({
		problem: { kind: "unknown", name: "Cost" },
	});
	expect(parseCalculated("[Twin] * 2", COLUMNS)).toEqual({
		problem: { kind: "ambiguous", name: "Twin" },
	});
	expect(parseCalculated("[Ratio] * 2", COLUMNS)).toEqual({
		problem: { kind: "calculated", name: "Ratio" },
	});
	expect(parseCalculated("2 * 3", COLUMNS)).toEqual({
		problem: { kind: "no-column" },
	});
	expect(parseCalculated("[Energy] *", COLUMNS)).toEqual({
		problem: { kind: "syntax" },
	});
	expect(parseCalculated("#1", COLUMNS)).toEqual({
		problem: { kind: "syntax" },
	});
});

test("usersOf names the calculated columns that read a column", () => {
	expect(usersOf(COLUMNS, "energy").map(({ id }) => id)).toEqual(["ratio"]);
	expect(usersOf(COLUMNS, "capacity")).toEqual([]);
});
