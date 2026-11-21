import { expect, test } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";

const G1 = { type: "generators", name: "g1" };

test("an object typed over a saved empty list is an edit, and the same list is none", () => {
	// Arrange
	const saved = { component_type: "Generator", name: "g1", carriers: [] };

	// Act
	const object = editField(emptyDraft("v7"), G1, "carriers", {}, saved);
	const list = editField(emptyDraft("v7"), G1, "carriers", [], saved);

	// Assert
	expect(object.entries).toEqual([
		{
			op: "update",
			...G1,
			patch: { carriers: {} },
			before: { carriers: [] },
		},
	]);
	expect(list.entries).toEqual([]);
});

test("a value with other keys over saved keys left unset is an edit", () => {
	// Arrange
	const saved = {
		component_type: "Generator",
		name: "g1",
		extra: { a: undefined },
	};

	// Act
	const moved = editField(
		emptyDraft("v7"),
		G1,
		"extra",
		{ b: undefined },
		saved,
	);

	// Assert
	expect(moved.entries).toStrictEqual([
		{
			op: "update",
			...G1,
			patch: { extra: { b: undefined } },
			before: { extra: { a: undefined } },
		},
	]);
});
