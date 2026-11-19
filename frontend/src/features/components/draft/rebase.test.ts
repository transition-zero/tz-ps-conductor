import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import { describe, expect, test } from "vitest";
import { component } from "#/test/fixtures";
import type { Draft, DraftEntry, EntryKey, IncomingField } from "./draft";
import {
	type AtVersion,
	applyRebase,
	type Choices,
	planRebase,
	unresolved,
} from "./rebase";

const BUS_REFERRERS = new Map<string, IncomingField[]>([
	["buses", [{ type: "generators", field: "bus", pattern: null }]],
]);

function draftOf(...entries: DraftEntry[]): Draft {
	return { baseVersion: "v-8", entries };
}

function at(
	components: Record<string, ComponentBody[]>,
	closures: Record<string, EntryKey[]> = {},
): AtVersion {
	return {
		target: "v-9",
		axis: { count: 3, first: "2030-01-01T00:00", last: "2030-01-01T02:00" },
		components: new Map(Object.entries(components)),
		closures: new Map(Object.entries(closures)),
	};
}

const updateCcgt = (
	patch: Record<string, unknown>,
	before: Record<string, unknown>,
): DraftEntry => ({
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch,
	before,
});

const createBattery: DraftEntry = {
	op: "create",
	type: "generators",
	name: "ES1-battery",
	body: { bus: "ES1", p_nom: 320 },
};

describe("an update", () => {
	test("carries over a field nobody else changed, and the base moves on", () => {
		// Arrange
		const draft = draftOf(updateCcgt({ p_nom: 3450 }, { p_nom: 3300 }));
		const current = at({
			generators: [
				component("Generator", "ES1-ccgt", { p_nom: 3300, marginal_cost: 61 }),
			],
		});

		// Act
		const rebase = planRebase(draft, current);
		const rebased = applyRebase(draft, rebase, new Map(), new Map());

		// Assert
		expect(rebase.items.map((item) => item.outcome)).toEqual(["carried"]);
		expect(unresolved(rebase, new Map())).toBe(0);
		expect(rebased).toEqual({
			baseVersion: "v-9",
			entries: [updateCcgt({ p_nom: 3450 }, { p_nom: 3300 })],
		});
	});

	test("flags a field changed on both sides with theirs, mine and the value before", () => {
		// Arrange
		const draft = draftOf(
			updateCcgt(
				{ p_nom: 3450, marginal_cost: 61 },
				{ p_nom: 3300, marginal_cost: 58.4 },
			),
		);
		const current = at({
			generators: [
				component("Generator", "ES1-ccgt", { p_nom: 3300, marginal_cost: 63 }),
			],
		});

		// Act
		const rebase = planRebase(draft, current);

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "flagged",
			conflicts: [
				{ field: "marginal_cost", before: 58.4, mine: 61, theirs: 63 },
			],
		});
		expect(unresolved(rebase, new Map())).toBe(1);
	});

	test("keep mine keeps the value, now against theirs", () => {
		// Arrange
		const draft = draftOf(
			updateCcgt(
				{ p_nom: 3450, marginal_cost: 61 },
				{ p_nom: 3300, marginal_cost: 58.4 },
			),
		);
		const rebase = planRebase(
			draft,
			at({
				generators: [
					component("Generator", "ES1-ccgt", {
						p_nom: 3300,
						marginal_cost: 63,
					}),
				],
			}),
		);
		const choices: Choices = new Map([
			["generators/ES1-ccgt", { fields: { marginal_cost: "mine" } }],
		]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, new Map());

		// Assert
		expect(unresolved(rebase, choices)).toBe(0);
		expect(rebased.entries).toEqual([
			updateCcgt(
				{ p_nom: 3450, marginal_cost: 61 },
				{ p_nom: 3300, marginal_cost: 63 },
			),
		]);
	});

	test("take theirs drops the field, and an emptied patch drops the entry", () => {
		// Arrange
		const draft = draftOf(
			updateCcgt({ marginal_cost: 61 }, { marginal_cost: 58.4 }),
		);
		const rebase = planRebase(
			draft,
			at({
				generators: [component("Generator", "ES1-ccgt", { marginal_cost: 63 })],
			}),
		);
		const choices: Choices = new Map([
			["generators/ES1-ccgt", { fields: { marginal_cost: "theirs" } }],
		]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, new Map());

		// Assert
		expect(rebased).toEqual({ baseVersion: "v-9", entries: [] });
	});

	test("a field the new version already holds at my value is dropped as already applied", () => {
		// Arrange
		const draft = draftOf(updateCcgt({ p_nom: 3450 }, { p_nom: 3300 }));

		// Act
		const rebase = planRebase(
			draft,
			at({
				generators: [component("Generator", "ES1-ccgt", { p_nom: 3450 })],
			}),
		);

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "dropped",
			dropped: "already-applied",
		});
	});

	test("whose component is gone is flagged until dropped", () => {
		// Arrange
		const draft = draftOf(updateCcgt({ p_nom: 3450 }, { p_nom: 3300 }));
		const rebase = planRebase(draft, at({ generators: [] }));
		const choices: Choices = new Map([["generators/ES1-ccgt", { drop: true }]]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, new Map());

		// Assert
		expect(rebase.items[0]).toMatchObject({ outcome: "flagged", gone: true });
		expect(unresolved(rebase, new Map())).toBe(1);
		expect(unresolved(rebase, choices)).toBe(0);
		expect(rebased.entries).toEqual([]);
	});

	test("a rename to a name now taken is flagged, and renaming again follows into other entries", () => {
		// Arrange
		const draft = draftOf(
			{
				op: "update",
				type: "buses",
				name: "ES3",
				patch: { name: "ES3-north" },
				before: { name: "ES3" },
			},
			{ ...createBattery, body: { bus: "ES3-north" } },
		);
		const rebase = planRebase(
			draft,
			at({
				buses: [component("Bus", "ES3"), component("Bus", "ES3-north")],
				generators: [],
			}),
		);
		const choices: Choices = new Map([["buses/ES3", { rename: "ES3-n" }]]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, BUS_REFERRERS);

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "flagged",
			taken: { name: "ES3-north", suggestion: "ES3-north 2" },
		});
		expect(rebased.entries).toEqual([
			{
				op: "update",
				type: "buses",
				name: "ES3",
				patch: { name: "ES3-n" },
				before: { name: "ES3" },
			},
			{ ...createBattery, body: { bus: "ES3-n" } },
		]);
	});
});

describe("a create", () => {
	test("carries over while its name is free", () => {
		// Act
		const rebase = planRebase(draftOf(createBattery), at({ generators: [] }));

		// Assert
		expect(rebase.items[0]).toMatchObject({ outcome: "carried" });
	});

	test("whose name is now taken is flagged with a free name to take instead", () => {
		// Arrange
		const draft = draftOf(createBattery);
		const rebase = planRebase(
			draft,
			at({ generators: [component("Generator", "ES1-battery")] }),
		);
		const choices: Choices = new Map([
			["generators/ES1-battery", { rename: "ES1-battery 2" }],
		]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, new Map());

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "flagged",
			taken: { name: "ES1-battery", suggestion: "ES1-battery 2" },
		});
		expect(rebased.entries).toEqual([
			{ ...createBattery, name: "ES1-battery 2" },
		]);
	});
});

describe("a delete", () => {
	const deleteSolar: DraftEntry = {
		op: "delete",
		type: "generators",
		name: "ES1-solar",
		cascade: false,
		referrers: [],
	};

	test("of a component already gone is dropped and noted", () => {
		// Arrange
		const draft = draftOf(deleteSolar);

		// Act
		const rebase = planRebase(draft, at({ generators: [] }));

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "dropped",
			dropped: "already-deleted",
		});
		expect(applyRebase(draft, rebase, new Map(), new Map()).entries).toEqual(
			[],
		);
	});

	const cascadeEs3: DraftEntry = {
		op: "delete",
		type: "buses",
		name: "ES3",
		cascade: true,
		referrers: [{ type: "generators", name: "ES3-wind" }],
	};

	test("with a cascade whose closure did not grow carries over with the closure read now", () => {
		// Act
		const rebase = planRebase(
			draftOf(cascadeEs3),
			at({ buses: [component("Bus", "ES3")] }, { "buses/ES3": [] }),
		);

		// Assert
		expect(rebase.items[0]).toMatchObject({
			outcome: "carried",
			entry: { ...cascadeEs3, referrers: [] },
		});
	});

	test("with a cascade whose closure grew is flagged with the new members, and keeping it takes them", () => {
		// Arrange
		const wind = { type: "generators", name: "ES3-wind" };
		const load = { type: "loads", name: "ES3-load" };
		const draft = draftOf(
			{
				op: "update",
				type: "loads",
				name: "ES3-load",
				patch: { p_set: 10 },
				before: { p_set: 5 },
			},
			cascadeEs3,
		);
		const rebase = planRebase(
			draft,
			at(
				{
					buses: [component("Bus", "ES3")],
					loads: [component("Load", "ES3-load", { p_set: 5 })],
				},
				{ "buses/ES3": [wind, load] },
			),
		);
		const choices: Choices = new Map([["buses/ES3", { keep: true }]]);

		// Act
		const rebased = applyRebase(draft, rebase, choices, new Map());

		// Assert
		expect(rebase.items[1]).toMatchObject({
			outcome: "flagged",
			grew: { closure: [wind, load], added: [load] },
		});
		expect(unresolved(rebase, new Map())).toBe(1);
		expect(rebased.entries).toEqual([
			{ ...cascadeEs3, referrers: [wind, load] },
		]);
	});
});
