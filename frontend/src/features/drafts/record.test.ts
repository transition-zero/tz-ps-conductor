import { expect, test } from "vitest";
import { createEntry, type DraftEntry } from "@/features/drafts/draft";
import {
	type DraftRecord,
	renamesOf,
	withCreateIds,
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

test("withoutSaved clears a sent series removal and keeps one another tab added during the save", () => {
	// Arrange
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } },
	};
	const current: DraftRecord = {
		...saved,
		seriesRemoved: {
			generators: { p_max_pu: { "Z1 gas": true, "Z2 wind": true } },
		},
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept).toEqual({
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});
});

test("withoutSaved keeps a removal another tab staged on another series base at the address the save sent", () => {
	// Arrange
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } },
	};
	const current: DraftRecord = { ...saved, seriesBaseVersion: "v8" };

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept).toEqual({
		baseVersion: "v8",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } },
	});
});

test("a removal another tab staged while the save renamed its component moves to the new name, keeping the name at its base", () => {
	// Arrange
	const rename: DraftEntry = {
		op: "update",
		type: "generators",
		name: "Z1 gas",
		patch: { name: "Z1 gas B" },
		before: { name: "Z1 gas" },
	};
	const saved: DraftRecord = {
		baseVersion: "v7",
		entries: [rename],
		series: {},
	};
	const current: DraftRecord = {
		...saved,
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } },
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept).toEqual({
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas B": true } } },
		seriesBaseNames: { generators: { "Z1 gas B": "Z1 gas" } },
	});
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

const constraintUpdate = (
	name: string,
	patch: Record<string, unknown>,
	before: Record<string, unknown>,
) => ({
	op: "update" as const,
	type: "custom_constraints",
	name,
	patch,
	before,
});

// A component edit another tab made, which keeps the draft from emptying.
const KEPT_EDIT = {
	op: "update" as const,
	type: "generators",
	name: "g1",
	patch: { p_nom: 20 },
	before: { p_nom: 10 },
};

const savedWith = (sent: DraftEntry[]): DraftRecord => ({
	baseVersion: "v7",
	entries: [],
	constraints: sent,
	series: {},
});

test("an expression another tab reverted while the save sent its edit goes back to its saved value", () => {
	// Arrange
	const saved = savedWith([
		constraintUpdate(
			"gas_cap",
			{ expression: "x <= 2", description: "Cap" },
			{ expression: "x <= 1", description: "" },
		),
	]);
	const current = {
		...saved,
		constraints: [
			constraintUpdate("gas_cap", { description: "Cap" }, { description: "" }),
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate(
			"gas_cap",
			{ expression: "x <= 1" },
			{ expression: "x <= 2" },
		),
	]);
});

test("a description another tab reverted while the save sent its edit goes back to its saved text", () => {
	// Arrange
	const saved = savedWith([
		constraintUpdate(
			"gas_cap",
			{ expression: "x <= 2", description: "New" },
			{ expression: "x <= 1", description: "Old" },
		),
	]);
	const current = {
		...saved,
		constraints: [
			constraintUpdate(
				"gas_cap",
				{ expression: "x <= 2" },
				{ expression: "x <= 1" },
			),
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate("gas_cap", { description: "Old" }, { description: "New" }),
	]);
});

test("an edit another tab reverted whole while the save sent it is taken back from the saved constraint", () => {
	// Arrange
	const saved = savedWith([
		constraintUpdate(
			"gas_cap",
			{ name: "thermal_cap", expression: "x <= 2" },
			{ name: "gas_cap", expression: "x <= 1" },
		),
	]);

	// Act
	const kept = withoutSaved(
		{ ...saved, entries: [KEPT_EDIT], constraints: [] },
		saved,
	);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate(
			"thermal_cap",
			{ name: "gas_cap", expression: "x <= 1" },
			{ name: "thermal_cap", expression: "x <= 2" },
		),
	]);
});

test("an add another tab took back while the save sent it is deleted from the saved version", () => {
	// Arrange
	const saved = savedWith([
		{
			op: "create",
			type: "custom_constraints",
			name: "coal_out",
			id: "c1",
			body: { expression: "x == 0" },
		},
	]);

	// Act
	const kept = withoutSaved(
		{ ...saved, entries: [KEPT_EDIT], constraints: [] },
		saved,
	);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "delete",
			type: "custom_constraints",
			name: "coal_out",
			cascade: false,
			referrers: [],
		},
	]);
});

test("a delete another tab made while the save renamed the constraint deletes it under its new name", () => {
	// Arrange
	const saved = savedWith([
		constraintUpdate("gas_cap", { name: "thermal_cap" }, { name: "gas_cap" }),
	]);
	const current = {
		...saved,
		constraints: [
			{
				op: "delete" as const,
				type: "custom_constraints",
				name: "gas_cap",
				cascade: false,
				referrers: [],
			},
		],
	};

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "delete",
			type: "custom_constraints",
			name: "thermal_cap",
			cascade: false,
			referrers: [],
		},
	]);
});

const COAL_SENT = {
	op: "create" as const,
	type: "custom_constraints",
	name: "coal_out",
	id: "c1",
	body: { expression: "x == 0" },
};

test("a take-back is listed before the changes kept beside it", () => {
	// Arrange
	const saved = savedWith([COAL_SENT]);
	const wind = constraintUpdate(
		"wind_share",
		{ description: "Wind" },
		{ description: "" },
	);

	// Act
	const kept = withoutSaved({ ...saved, constraints: [wind] }, saved);

	// Assert
	expect(kept?.constraints).toEqual([
		{
			op: "delete",
			type: "custom_constraints",
			name: "coal_out",
			cascade: false,
			referrers: [],
		},
		wind,
	]);
});

test("an add another tab replaced with another of its name becomes an edit of the constraint the save added", () => {
	// Arrange
	const saved = savedWith([COAL_SENT]);
	const replacement = {
		...COAL_SENT,
		id: "c2",
		body: { expression: "x <= 1", description: "Other" },
	};

	// Act
	const kept = withoutSaved(
		{ ...saved, entries: [KEPT_EDIT], constraints: [replacement] },
		saved,
	);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate(
			"coal_out",
			{ expression: "x <= 1", description: "Other" },
			{ expression: "x == 0", description: "" },
		),
	]);
});

test("a draft begun after the one sent keeps only its own fields, under the name the save wrote", () => {
	// Arrange
	const saved = savedWith([
		constraintUpdate(
			"gas_cap",
			{ name: "thermal_cap", description: "Cap" },
			{ name: "gas_cap", description: "" },
		),
	]);
	const current = {
		...saved,
		constraints: [
			constraintUpdate(
				"gas_cap",
				{ expression: "x <= 2" },
				{ expression: "x <= 1" },
			),
		],
	};

	// Act
	const kept = withoutSaved(current, saved, false);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate(
			"thermal_cap",
			{ expression: "x <= 2" },
			{ expression: "x <= 1" },
		),
	]);
});

test("an add replaced with another of its name in another case is matched as the API matches names", () => {
	// Arrange
	const saved = savedWith([COAL_SENT]);
	const replacement = {
		...COAL_SENT,
		name: "Coal_Out",
		id: "c2",
		body: { expression: "x <= 1" },
	};

	// Act
	const kept = withoutSaved(
		{ ...saved, entries: [KEPT_EDIT], constraints: [replacement] },
		saved,
	);

	// Assert
	expect(kept?.constraints).toEqual([
		constraintUpdate(
			"coal_out",
			{ name: "Coal_Out", expression: "x <= 1" },
			{ name: "coal_out", expression: "x == 0" },
		),
	]);
});

test("withCreateIds names each create the old app left without an id by its place, the same on every read", () => {
	// Arrange
	const old = (): DraftRecord => ({
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z4", body: {} },
			{ op: "create", type: "buses", name: "Z5", id: "u5", body: {} },
		],
		constraints: [{ op: "create", type: "constraints", name: "c", body: {} }],
		series: {},
	});

	// Act
	const first = withCreateIds(old());
	const again = withCreateIds(old());

	// Assert
	expect(first).toEqual(again);
	expect(first.entries.map((each) => each.op === "create" && each.id)).toEqual([
		"component-create-0",
		"u5",
	]);
	expect(first.constraints?.[0]).toMatchObject({ id: "constraint-create-0" });
});

test("withCreateIds keeps a record whose creates all have ids", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [createEntry({ type: "buses", name: "Z4" }, {})],
		series: {},
	};

	// Act
	const read = withCreateIds(record);

	// Assert
	expect(read).toBe(record);
});

test("withCreateIds gives no create an id another create already holds", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z4", body: {} },
			{
				op: "create",
				type: "buses",
				name: "Z5",
				id: "component-create-0",
				body: {},
			},
		],
		series: {},
	};

	// Act
	const ids = withCreateIds(record).entries.map(
		(each) => each.op === "create" && each.id,
	);

	// Assert
	expect(new Set(ids).size).toBe(2);
	expect(ids[1]).toBe("component-create-0");
});
