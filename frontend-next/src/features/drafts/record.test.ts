import { expect, test } from "vitest";
import { createEntry } from "@/features/drafts/draft";
import {
	type DraftRecord,
	renamesOf,
	withoutSaved,
} from "@/features/drafts/record";

// Parsed, since `__proto__` in an object literal sets the prototype instead.
const proto = (series: string): DraftRecord => ({
	baseVersion: "v7",
	entries: [],
	series: JSON.parse(series),
	values: { generators: { p_max_pu: { "Z1 gas": new Float64Array([1, 1]) } } },
});

test("withoutSaved clears a __proto__ component's sent cells when another tab wrote during the save", () => {
	// Arrange
	const saved = proto('{"generators":{"p_max_pu":{"__proto__":{"0":"0.5"}}}}');
	const current = proto(
		'{"generators":{"p_max_pu":{"__proto__":{"0":"0.5"},"Z2 wind":{"0":"0.3"}}}}',
	);

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(JSON.stringify(kept)).toBe(
		JSON.stringify({
			baseVersion: "v7",
			entries: [],
			series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.3" } } } },
		}),
	);
});

test("a created component is matched across a rename by its id, even with another body, and not by a create renamed onto its name", () => {
	// Arrange
	const wind = createEntry({ type: "generators", name: "A" }, { bus: "b1" });
	const solar = createEntry({ type: "generators", name: "B" }, { bus: "b1" });
	const before = { entries: [wind, solar] };

	// Act
	const renames = renamesOf(before, {
		entries: [
			{ ...wind, name: "C", body: { bus: "b2" } },
			{ ...solar, name: "A" },
		],
	});

	// Assert
	expect(renames.get("generators")).toEqual(
		new Map([
			["A", "C"],
			["B", "A"],
		]),
	);
});

test("a constraint edited in another tab while its rename was saved keeps only that edit, under the name the save wrote", () => {
	// Arrange
	const sent = {
		op: "update" as const,
		type: "custom_constraints",
		name: "gas_cap",
		patch: { name: "thermal_cap" },
		before: { name: "gas_cap" },
	};
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		constraints: [sent],
		series: {},
	};
	const current: DraftRecord = {
		...saved,
		constraints: [
			{
				...sent,
				patch: { name: "thermal_cap", description: "Cap" },
				before: { name: "gas_cap", description: "" },
			},
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "thermal_cap",
			patch: { description: "Cap" },
			before: { description: "" },
		},
	]);
});

test("a constraint added and then edited in another tab while the add was saved becomes an edit of the constraint the save added", () => {
	// Arrange
	const sent = {
		op: "create" as const,
		type: "custom_constraints",
		name: "coal_out",
		id: "c1",
		body: { expression: "x == 0" },
	};
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		constraints: [sent],
		series: {},
	};
	const current: DraftRecord = {
		...saved,
		constraints: [
			{ ...sent, body: { expression: "x == 0", description: "No coal" } },
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "coal_out",
			patch: { description: "No coal" },
			before: { description: "" },
		},
	]);
});

const renamedWith = (patch: object, before: object) => ({
	op: "update" as const,
	type: "custom_constraints",
	name: "gas_cap",
	patch: { name: "thermal_cap", ...patch },
	before: { name: "gas_cap", ...before },
});

test("a description another tab cleared while the save sent it goes back to the API's empty one", () => {
	// Arrange
	const sent = renamedWith({ description: "Cap" }, { description: "" });
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		constraints: [sent],
		series: {},
	};
	const current: DraftRecord = {
		...saved,
		constraints: [renamedWith({}, {})],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "thermal_cap",
			patch: { description: "" },
			before: { description: "Cap" },
		},
	]);
});

test("a rename another tab took back while the save sent it renames the saved constraint back", () => {
	// Arrange
	const sent = renamedWith({ description: "Cap" }, { description: "" });
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		constraints: [sent],
		series: {},
	};
	const current: DraftRecord = {
		...saved,
		constraints: [
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { description: "Cap" },
				before: { description: "" },
			},
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "thermal_cap",
			patch: { name: "gas_cap" },
			before: { name: "thermal_cap" },
		},
	]);
});
