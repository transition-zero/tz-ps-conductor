import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import {
	createComponent,
	createComponents,
	type Draft,
	type DraftEntry,
	editField,
	emptyDraft,
	holdTypedFields,
	holdTypedFieldsOf,
	overlayRows,
	toBatch,
} from "@/features/drafts/draft";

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

test("a large overlay marks each row by its own type's entries and the cascades that take it", () => {
	// Arrange
	const saved: ComponentBody[] = Array.from({ length: 5000 }, (_, index) => ({
		component_type: "Generator",
		name: `g${index}`,
		p_nom: index,
	}));
	const entries: DraftEntry[] = [
		{ op: "create", type: "generators", name: "new", body: { p_nom: 7 } },
		{ op: "create", type: "buses", name: "bus", body: {} },
		{
			op: "update",
			type: "generators",
			name: "g10",
			patch: { p_nom: 99 },
			before: { p_nom: 10 },
		},
		{
			op: "update",
			type: "buses",
			name: "g11",
			patch: { v_nom: 1 },
			before: { v_nom: null },
		},
		{
			op: "delete",
			type: "generators",
			name: "g20",
			cascade: false,
			referrers: [],
		},
		{ op: "delete", type: "buses", name: "g21", cascade: false, referrers: [] },
		{
			op: "delete",
			type: "buses",
			name: "Z1",
			cascade: true,
			referrers: [
				{ type: "generators", name: "g30" },
				{ type: "loads", name: "g31" },
			],
		},
		{
			op: "delete",
			type: "buses",
			name: "Z2",
			cascade: false,
			referrers: [{ type: "generators", name: "g40" }],
		},
		...Array.from(
			{ length: 2000 },
			(_, index): DraftEntry => ({
				op: "update",
				type: "generators",
				name: `g${1000 + index}`,
				patch: { p_nom: -index },
				before: { p_nom: 1000 + index },
			}),
		),
	];
	const draft: Draft = { baseVersion: "v7", entries };

	// Act
	const rows = overlayRows(draft, "generators", "Generator", saved);

	// Assert
	expect(rows).toHaveLength(5001);
	const byKey = new Map(rows.map((row) => [row.key, row]));
	expect(byKey.get("new")).toMatchObject({
		status: "created",
		body: { component_type: "Generator", name: "new", p_nom: 7 },
	});
	expect(byKey.has("bus")).toBe(false);
	expect(byKey.get("g10")).toMatchObject({
		status: "updated",
		changed: ["p_nom"],
		body: { p_nom: 99 },
		saved: { p_nom: 10 },
	});
	expect(byKey.get("g2999")).toMatchObject({
		status: "updated",
		body: { p_nom: -1999 },
	});
	expect(byKey.get("g20")?.status).toBe("deleted");
	expect(byKey.get("g30")?.status).toBe("deleted");
	for (const untouched of ["g11", "g21", "g31", "g40", "g3000"]) {
		expect(byKey.get(untouched)).toMatchObject({ changed: [] });
		expect(byKey.get(untouched)?.status).toBeUndefined();
	}
	expect(rows.filter((row) => row.status === "updated")).toHaveLength(2001);
	expect(rows.filter((row) => row.status === "deleted")).toHaveLength(2);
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

test("a create never replaces an entry already under its name", () => {
	// Arrange
	const edited = editField(emptyDraft("v7"), G1, "p_nom", 5, {
		component_type: "Generator",
		name: "g1",
	});

	// Act
	const created = createComponent(edited, "generators", { name: "g1" });

	// Assert
	expect(created).toBe(edited);
});

test("20,000 creates land in one pass, after the entries held, skipping a name already taken", () => {
	// Arrange
	const held = createComponent(emptyDraft("v7"), "generators", { name: "g7" });
	const bodies = Array.from({ length: 20_000 }, (_, index) => ({
		name: `g${index}`,
		p_nom: index,
	}));
	const started = performance.now();

	// Act
	const draft = createComponents(held, "generators", bodies);

	// Assert
	expect(performance.now() - started).toBeLessThan(2000);
	expect(draft.entries).toHaveLength(20_000);
	expect(draft.entries[0]).toBe(held.entries[0]);
	expect(draft.entries[1]).toMatchObject({
		op: "create",
		type: "generators",
		name: "g0",
		body: { p_nom: 0 },
	});
	expect(draft.entries.filter((each) => each.name === "g7")).toHaveLength(1);
});

test("typed references of 10,000 retyped rows are held in one pass, as one row at a time holds them", () => {
	// Arrange
	const fields = [
		{ type: "shapes", field: "idx", pattern: null, typeFromField: "component" },
	];
	const shapes = (count: number) => {
		const saved = new Map(
			Array.from({ length: count }, (_, index) => [
				`s${index}`,
				{
					component_type: "Shape",
					name: `s${index}`,
					component: "Bus",
					idx: "Z1",
				},
			]),
		);
		const draft: Draft = {
			baseVersion: "v7",
			entries: [...saved.keys()].map((name) => ({
				op: "update",
				type: "shapes",
				name,
				patch: { component: "Line" },
				before: { component: "Bus" },
			})),
		};
		return { saved, draft };
	};
	const few = shapes(100);
	const many = shapes(10_000);
	const oneAtATime = [...few.saved].reduce(
		(each, [name, body]) =>
			holdTypedFields(
				each,
				few.draft,
				{ type: "shapes", name },
				body,
				fields,
				new Map(),
			),
		few.draft,
	);
	const rowsOf = (saved: typeof many.saved) =>
		[...saved].map(([name, body]) => ({ name, saved: body }));
	const started = performance.now();

	// Act
	const held = holdTypedFieldsOf(
		many.draft,
		many.draft,
		"shapes",
		rowsOf(many.saved),
		fields,
		new Map(),
	);

	// Assert
	expect(performance.now() - started).toBeLessThan(2000);
	expect(
		holdTypedFieldsOf(
			few.draft,
			few.draft,
			"shapes",
			rowsOf(few.saved),
			fields,
			new Map(),
		),
	).toEqual(oneAtATime);
	expect(held.entries[0]).toMatchObject({
		patch: { component: "Line", idx: "Z1" },
		before: { component: "Bus", idx: "Z1" },
	});
});

test("the batch sends no create a cascade takes", () => {
	// Arrange
	const draft = {
		baseVersion: "v7",
		entries: [
			{
				op: "create" as const,
				type: "links",
				name: "K9",
				body: { bus0: "B1" },
			},
			{
				op: "delete" as const,
				type: "buses",
				name: "B1",
				cascade: true,
				referrers: [{ type: "links", name: "K9" }],
			},
		],
	};

	// Act
	const { batch, sources } = toBatch(draft, "Title", "");

	// Assert
	expect(batch.operations).toEqual([
		{ op: "delete", type: "buses", name: "B1", cascade: true },
	]);
	expect(sources).toEqual([{ type: "buses", name: "B1" }]);
});
