import { describe, expect, test } from "vitest";
import { component } from "#/test/fixtures";
import {
	createComponent,
	type Draft,
	deleteComponent,
	deletedBy,
	editField,
	emptyDraft,
	type IncomingField,
	overlayRows,
	renameComponent,
	restoreComponent,
	revertEntry,
	revertField,
	toBatch,
	typeCounts,
} from "./draft";

const CCGT = component("Generator", "ES1-ccgt", {
	bus: "ES1",
	p_nom: 3300,
	marginal_cost: 58.4,
});
const SOLAR = component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 });
const ES3 = component("Bus", "ES3", { v_nom: 220 });

const BUS_REFERRERS: IncomingField[] = [
	{ type: "generators", field: "bus", pattern: null },
	{ type: "links", field: "bus0", pattern: null },
	{
		type: "links",
		field: "bus",
		pattern: String.raw`^bus(?:[2-9]|[1-9]\d+)(?![\s\S])`,
	},
];

const ccgt = { type: "generators", name: "ES1-ccgt" };
const solar = { type: "generators", name: "ES1-solar" };
const es3 = { type: "buses", name: "ES3" };

function base(): Draft {
	return emptyDraft("v-8");
}

describe("an edit", () => {
	test("joins the draft as an update holding the value before it", () => {
		// Act
		const draft = editField(base(), ccgt, "p_nom", 3450, CCGT);

		// Assert
		expect(draft.entries).toEqual([
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 3450 },
				before: { p_nom: 3300 },
			},
		]);
	});

	test("keeps the first before-value across later edits of the field", () => {
		// Act
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, ccgt, "p_nom", 3500, CCGT);

		// Assert
		expect(draft.entries[0]).toMatchObject({
			patch: { p_nom: 3500 },
			before: { p_nom: 3300 },
		});
	});

	test("back to its before-value leaves the patch, and an empty patch leaves the draft", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, ccgt, "marginal_cost", 61, CCGT);

		// Act
		draft = editField(draft, ccgt, "p_nom", 3300, CCGT);
		const afterOne = draft;
		draft = editField(draft, ccgt, "marginal_cost", 58.4, CCGT);

		// Assert
		expect(afterOne.entries[0]).toMatchObject({
			patch: { marginal_cost: 61 },
			before: { marginal_cost: 58.4 },
		});
		expect(draft.entries).toEqual([]);
	});

	test("reset to default is null in the patch, and its before-value is null for a field the component left out", () => {
		// Act
		let draft = editField(base(), ccgt, "marginal_cost", null, CCGT);
		draft = editField(draft, solar, "marginal_cost", 12, SOLAR);

		// Assert
		expect(draft.entries).toMatchObject([
			{ patch: { marginal_cost: null }, before: { marginal_cost: 58.4 } },
			{ patch: { marginal_cost: 12 }, before: { marginal_cost: null } },
		]);
	});

	test("resetting a field the component left out changes nothing", () => {
		// Act
		const draft = editField(base(), solar, "marginal_cost", null, SOLAR);

		// Assert
		expect(draft.entries).toEqual([]);
	});

	test("of a curve compares by value, whatever its key order", () => {
		// Arrange
		const curved = component("Generator", "curved", {
			cost: { "0": 1, "10": 2 },
		});
		const key = { type: "generators", name: "curved" };

		// Act
		const draft = editField(base(), key, "cost", { "10": 2, "0": 1 }, curved);

		// Assert
		expect(draft.entries).toEqual([]);
	});

	test("on a created component changes its body, and reset removes the field", () => {
		// Arrange
		let draft = createComponent(base(), "generators", {
			name: "ES1-battery",
			bus: "ES1",
			p_nom: 500,
		});
		const battery = { type: "generators", name: "ES1-battery" };

		// Act
		draft = editField(draft, battery, "p_nom", 600, undefined);
		draft = editField(draft, battery, "bus", null, undefined);

		// Assert
		expect(draft.entries).toEqual([
			{
				op: "create",
				type: "generators",
				name: "ES1-battery",
				body: { p_nom: 600 },
			},
		]);
	});
});

describe("revert", () => {
	test("per field restores that field alone", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, ccgt, "marginal_cost", 61, CCGT);

		// Act
		draft = revertField(draft, ccgt, "p_nom", []);

		// Assert
		expect(draft.entries[0]).toMatchObject({
			patch: { marginal_cost: 61 },
			before: { marginal_cost: 58.4 },
		});
	});

	test("of an entry's last field removes the entry", () => {
		// Arrange
		const draft = editField(base(), ccgt, "p_nom", 3450, CCGT);

		// Act
		const reverted = revertField(draft, ccgt, "p_nom", []);

		// Assert
		expect(reverted.entries).toEqual([]);
	});

	test("per entry removes the entry and keeps the others", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, solar, "p_nom", 4000, SOLAR);

		// Act
		draft = revertEntry(draft, ccgt, []);

		// Assert
		expect(draft.entries).toMatchObject([{ name: "ES1-solar" }]);
	});
});

describe("a rename", () => {
	test("is a name in the patch, keyed by the original name", () => {
		// Act
		const draft = renameComponent(base(), es3, "ES3-north", ES3, []);

		// Assert
		expect(draft.entries).toEqual([
			{
				op: "update",
				type: "buses",
				name: "ES3",
				patch: { name: "ES3-north" },
				before: { name: "ES3" },
			},
		]);
	});

	test("rewrites references to the old name inside other draft entries", () => {
		// Arrange
		let draft = editField(base(), ccgt, "bus", "ES3", CCGT);
		draft = createComponent(draft, "links", {
			name: "chp",
			bus0: "ES3",
			bus1: "ES1",
			bus2: "ES3",
			carrier: "ES3",
		});
		draft = createComponent(draft, "loads", { name: "l", bus: "ES3" });

		// Act
		draft = renameComponent(draft, es3, "ES3-north", ES3, BUS_REFERRERS);

		// Assert
		expect(draft.entries).toMatchObject([
			{ name: "ES1-ccgt", patch: { bus: "ES3-north" }, before: { bus: "ES1" } },
			{
				name: "chp",
				body: {
					bus0: "ES3-north",
					bus1: "ES1",
					bus2: "ES3-north",
					carrier: "ES3",
				},
			},
			{ name: "l", body: { bus: "ES3" } },
			{ name: "ES3", patch: { name: "ES3-north" } },
		]);
	});

	test("again rewrites from the current name, and back to the original undoes it", () => {
		// Arrange
		let draft = editField(base(), ccgt, "bus", "ES3", CCGT);
		draft = renameComponent(draft, es3, "ES3-north", ES3, BUS_REFERRERS);

		// Act
		draft = renameComponent(draft, es3, "ES3-n", ES3, BUS_REFERRERS);
		const twice = draft;
		draft = revertField(draft, es3, "name", BUS_REFERRERS);

		// Assert
		expect(twice.entries).toMatchObject([
			{ patch: { bus: "ES3-n" } },
			{ patch: { name: "ES3-n" }, before: { name: "ES3" } },
		]);
		expect(draft.entries).toMatchObject([{ patch: { bus: "ES3" } }]);
		expect(draft.entries).toHaveLength(1);
	});

	test("that rewrites a reference back to its saved value takes that change out of the draft", () => {
		// Arrange
		const onEs3 = component("Generator", "ES3-ccgt", { bus: "ES3" });
		const es3Ccgt = { type: "generators", name: "ES3-ccgt" };
		let draft = renameComponent(base(), es3, "ES3n", ES3, BUS_REFERRERS);
		draft = editField(draft, es3Ccgt, "bus", "ES3n", onEs3);

		// Act
		draft = revertField(draft, es3, "name", BUS_REFERRERS);

		// Assert
		expect(draft.entries).toEqual([]);
	});

	test("that rewrites one reference back to its saved value keeps the entry's other changes", () => {
		// Arrange
		const onEs3 = component("Generator", "ES3-ccgt", { bus: "ES3", p_nom: 10 });
		const es3Ccgt = { type: "generators", name: "ES3-ccgt" };
		let draft = renameComponent(base(), es3, "ES3n", ES3, BUS_REFERRERS);
		draft = editField(draft, es3Ccgt, "bus", "ES3n", onEs3);
		draft = editField(draft, es3Ccgt, "p_nom", 20, onEs3);

		// Act
		draft = revertField(draft, es3, "name", BUS_REFERRERS);

		// Assert
		expect(draft.entries).toEqual([
			{
				op: "update",
				type: "generators",
				name: "ES3-ccgt",
				patch: { p_nom: 20 },
				before: { p_nom: 10 },
			},
		]);
	});

	test("of a created component renames the create", () => {
		// Arrange
		let draft = createComponent(base(), "buses", { name: "ES9" });
		draft = createComponent(draft, "generators", { name: "g", bus: "ES9" });

		// Act
		draft = renameComponent(
			draft,
			{ type: "buses", name: "ES9" },
			"ES9-south",
			undefined,
			BUS_REFERRERS,
		);

		// Assert
		expect(draft.entries).toEqual([
			{ op: "create", type: "buses", name: "ES9-south", body: {} },
			{
				op: "create",
				type: "generators",
				name: "g",
				body: { bus: "ES9-south" },
			},
		]);
	});

	test("matches a port family's members by the family's pattern", () => {
		// Arrange
		const draft = createComponent(base(), "links", {
			name: "chp",
			"port.2": "ES3",
			portx2: "ES3",
		});

		// Act
		const renamed = renameComponent(draft, es3, "ES3-north", ES3, [
			{
				type: "links",
				field: "port.",
				pattern: String.raw`^port\.(?:[2-9]|[1-9]\d+)(?![\s\S])`,
			},
		]);

		// Assert
		expect(renamed.entries[0]).toMatchObject({
			body: { "port.2": "ES3-north", portx2: "ES3" },
		});
	});
});

describe("a delete", () => {
	test("of a created component removes the create", () => {
		// Arrange
		const draft = createComponent(base(), "buses", { name: "ES9" });

		// Act
		const deleted = deleteComponent(
			draft,
			{ type: "buses", name: "ES9" },
			{
				cascade: false,
				referrers: [],
			},
			[],
		);

		// Assert
		expect(deleted.entries).toEqual([]);
	});

	test("of an updated component replaces the update", () => {
		// Arrange
		const draft = editField(base(), ccgt, "p_nom", 3450, CCGT);

		// Act
		const deleted = deleteComponent(
			draft,
			ccgt,
			{ cascade: false, referrers: [] },
			[],
		);

		// Assert
		expect(deleted.entries).toEqual([
			{
				op: "delete",
				type: "generators",
				name: "ES1-ccgt",
				cascade: false,
				referrers: [],
			},
		]);
	});

	test("with cascade drops every entry its closure covers", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = deleteComponent(
			draft,
			solar,
			{ cascade: false, referrers: [] },
			[],
		);
		draft = renameComponent(draft, es3, "ES3-north", ES3, []);

		// Act
		draft = deleteComponent(
			draft,
			{ type: "buses", name: "ES1" },
			{ cascade: true, referrers: [ccgt, solar] },
			[],
		);

		// Assert
		expect(draft.entries).toMatchObject([
			{ op: "update", name: "ES3" },
			{ op: "delete", name: "ES1", cascade: true },
		]);
		expect(draft.entries).toHaveLength(2);
	});
});

describe("a restore", () => {
	const es1 = { type: "buses", name: "ES1" };

	function cascaded(): Draft {
		let draft = deleteComponent(
			base(),
			solar,
			{ cascade: false, referrers: [] },
			[],
		);
		draft = deleteComponent(
			draft,
			es1,
			{ cascade: true, referrers: [ccgt] },
			[],
		);
		return draft;
	}

	test("of a deleted component removes its delete", () => {
		// Act
		const restored = restoreComponent(cascaded(), solar);

		// Assert
		expect(restored.entries).toMatchObject([{ op: "delete", name: "ES1" }]);
		expect(restored.entries).toHaveLength(1);
	});

	test("of a component a cascade takes removes that cascade", () => {
		// Arrange
		const draft = cascaded();
		expect(deletedBy(draft, ccgt)).toMatchObject({ name: "ES1" });

		// Act
		const restored = restoreComponent(draft, ccgt);

		// Assert
		expect(restored.entries).toMatchObject([
			{ op: "delete", name: "ES1-solar" },
		]);
		expect(restored.entries).toHaveLength(1);
		expect(deletedBy(restored, ccgt)).toBeUndefined();
	});

	test("of a component the draft does not delete changes nothing", () => {
		// Arrange
		const draft = editField(cascaded(), es3, "v_nom", 230, ES3);

		// Act
		const restored = restoreComponent(draft, es3);

		// Assert
		expect(restored).toBe(draft);
	});
});

describe("toBatch", () => {
	test("sends renames, then creates and updates in draft order, then deletes", () => {
		// Arrange
		let draft = deleteComponent(
			base(),
			solar,
			{ cascade: false, referrers: [] },
			[],
		);
		draft = editField(draft, ccgt, "p_nom", 3450, CCGT);
		draft = createComponent(draft, "generators", { name: "new", bus: "ES3" });
		draft = renameComponent(draft, es3, "ES3-north", ES3, BUS_REFERRERS);
		draft = deleteComponent(
			draft,
			{ type: "buses", name: "ES1" },
			{ cascade: true, referrers: [] },
			[],
		);

		// Act
		const { batch, sources } = toBatch(draft, "Edit 3 generators", "");

		// Assert
		expect(batch).toEqual({
			title: "Edit 3 generators",
			operations: [
				{
					op: "update",
					type: "buses",
					name: "ES3",
					body: { name: "ES3-north" },
				},
				{
					op: "update",
					type: "generators",
					name: "ES1-ccgt",
					body: { p_nom: 3450 },
				},
				{
					op: "create",
					type: "generators",
					name: "new",
					body: { bus: "ES3-north" },
				},
				{ op: "delete", type: "generators", name: "ES1-solar" },
				{ op: "delete", type: "buses", name: "ES1", cascade: true },
			],
		});
		expect(sources).toEqual([
			{ type: "buses", name: "ES3" },
			{ type: "generators", name: "ES1-ccgt" },
			{ type: "generators", name: "new" },
			{ type: "generators", name: "ES1-solar" },
			{ type: "buses", name: "ES1" },
		]);
	});

	test("sends an update's whole patch, and a description only when one is written", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, ccgt, "marginal_cost", null, CCGT);

		// Act
		const { batch } = toBatch(draft, "Edit 1 generator", "  Repowered. ");

		// Assert
		expect(batch).toEqual({
			title: "Edit 1 generator",
			description: "  Repowered. ",
			operations: [
				{
					op: "update",
					type: "generators",
					name: "ES1-ccgt",
					body: { p_nom: 3450, marginal_cost: null },
				},
			],
		});
	});
});

test("the draft keeps the version it was started on", () => {
	// Act
	const draft = editField(emptyDraft("v-8"), ccgt, "p_nom", 1, CCGT);

	// Assert
	expect(draft.baseVersion).toBe("v-8");
});

describe("overlayRows", () => {
	test("shows creates first, updated values with their changed fields, and deletes, by original name", () => {
		// Arrange
		let draft = editField(base(), ccgt, "p_nom", 3450, CCGT);
		draft = editField(draft, ccgt, "marginal_cost", null, CCGT);
		draft = renameComponent(draft, ccgt, "ES1-gas", CCGT, []);
		draft = deleteComponent(
			draft,
			solar,
			{ cascade: false, referrers: [] },
			[],
		);
		draft = createComponent(draft, "generators", { name: "new", p_nom: 5 });
		draft = createComponent(draft, "buses", { name: "elsewhere" });

		// Act
		const rows = overlayRows(draft, "generators", "Generator", [CCGT, SOLAR]);

		// Assert
		expect(rows).toEqual([
			{
				key: "new",
				status: "created",
				changed: [],
				body: { component_type: "Generator", name: "new", p_nom: 5 },
			},
			{
				key: "ES1-ccgt",
				status: "updated",
				changed: ["p_nom", "marginal_cost", "name"],
				body: {
					component_type: "Generator",
					name: "ES1-gas",
					bus: "ES1",
					p_nom: 3450,
					marginal_cost: null,
				},
				saved: CCGT,
			},
			{
				key: "ES1-solar",
				status: "deleted",
				changed: [],
				body: SOLAR,
				saved: SOLAR,
			},
		]);
	});

	test("strikes a component a cascade in another type takes", () => {
		// Arrange
		const draft = deleteComponent(
			base(),
			{ type: "buses", name: "ES1" },
			{ cascade: true, referrers: [solar] },
			[],
		);

		// Act
		const rows = overlayRows(draft, "generators", "Generator", [CCGT, SOLAR]);

		// Assert
		expect(rows.map((row) => [row.key, row.status])).toEqual([
			["ES1-ccgt", undefined],
			["ES1-solar", "deleted"],
		]);
		expect(rows[0]?.body).toBe(CCGT);
	});
});

test("typeCounts counts entries per type in first-touched order", () => {
	// Arrange
	let draft = editField(base(), ccgt, "p_nom", 1, CCGT);
	draft = renameComponent(draft, es3, "ES3-north", ES3, []);
	draft = editField(draft, ccgt, "marginal_cost", 2, CCGT);
	draft = editField(draft, solar, "p_nom", 2, SOLAR);

	// Act
	const counts = typeCounts(draft);

	// Assert
	expect([...counts]).toEqual([
		["generators", 2],
		["buses", 1],
	]);
});
