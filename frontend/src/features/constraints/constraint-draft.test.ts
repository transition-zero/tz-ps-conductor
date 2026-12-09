import { expect, test } from "vitest";
import { editConstraint } from "@/features/constraints/constraint-draft";
import type { DraftRow } from "@/features/drafts/draft";

// A row as the grid drew it: the create `c1`, then named coal_out.
const DRAWN: DraftRow = {
	key: "coal_out",
	id: "c1",
	status: "created",
	changed: [],
	body: { component_type: "", name: "coal_out", expression: "x == 0" },
};

const create = (name: string, id: string) => ({
	op: "create" as const,
	type: "custom_constraints",
	name,
	id,
	body: { expression: "x == 0" },
});

test("an edit replayed on a draft where another tab renamed the create lands on the create by its id", () => {
	// Arrange
	const part = { baseVersion: "v7", entries: [create("coal_zero", "c1")] };

	// Act
	const next = editConstraint(part, DRAWN, { description: "No coal" });

	// Assert
	expect(next.entries).toEqual([
		{
			...create("coal_zero", "c1"),
			body: { expression: "x == 0", description: "No coal" },
		},
	]);
});

test("an edit replayed on a draft where another create now holds the row's name changes nothing", () => {
	// Arrange
	const part = { baseVersion: "v7", entries: [create("coal_out", "c2")] };

	// Act
	const next = editConstraint(part, DRAWN, { description: "No coal" });

	// Assert
	expect(next).toBe(part);
});

test("a saved constraint another tab deleted takes no edit", () => {
	// Arrange
	const part = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete" as const,
				type: "custom_constraints",
				name: "gas_cap",
				cascade: false,
				referrers: [],
			},
		],
	};
	const row: DraftRow = {
		key: "gas_cap",
		changed: [],
		body: { component_type: "", name: "gas_cap", expression: "y <= 1" },
		saved: { component_type: "", name: "gas_cap", expression: "y <= 1" },
	};

	// Act
	const next = editConstraint(part, row, { description: "Cap" });

	// Assert
	expect(next).toBe(part);
});

test("a rename replayed on a draft where another tab took the name, in any case, changes nothing", () => {
	// Arrange
	const part = {
		baseVersion: "v7",
		entries: [create("coal_out", "c1"), create("COAL_ZERO", "c2")],
	};
	const taken = () => ["COAL_ZERO"];

	// Act
	const next = editConstraint(part, DRAWN, {}, "coal_zero", taken);

	// Assert
	expect(next).toBe(part);
});
