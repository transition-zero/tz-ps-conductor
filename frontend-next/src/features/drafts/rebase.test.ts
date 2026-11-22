import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import {
	type AtVersion,
	applyRebase,
	planRebase,
	seriesId,
	seriesLeftOutCounts,
} from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { axisFingerprint } from "@/features/drafts/series-draft";

const NAMES = Array.from({ length: 4000 }, (_, index) => `G${index}`);
const KEPT = NAMES.filter((_, index) => index % 2 === 0);

const RECORD: DraftRecord = {
	baseVersion: "v7",
	entries: [
		{
			op: "update",
			type: "generators",
			name: "G0",
			patch: { p_nom: 20 },
			before: { p_nom: 10 },
		},
	],
	series: {
		generators: {
			p_max_pu: Object.fromEntries(NAMES.map((name) => [name, { "0": "0.5" }])),
		},
	},
	values: {
		generators: {
			p_max_pu: Object.fromEntries(
				NAMES.map((name) => [name, new Float64Array([1, 2])]),
			),
		},
	},
};

// Only the even-numbered generators are still held at the target.
function atV8(axis: "same" | "changed"): AtVersion {
	return {
		target: "v8",
		axis: axisFingerprint(["a", "b"]),
		components: new Map([
			[
				"generators",
				KEPT.map(
					(name) =>
						({ component_type: "Generator", name, p_nom: 10 }) as ComponentBody,
				),
			],
		]),
		series: {
			axis,
			changed: new Map(
				KEPT.map((component) => [
					seriesId({ type: "generators", attribute: "p_max_pu", component }),
					false,
				]),
			),
		},
	};
}

test("thousands of series edits to one attribute are all left out when the time axis changed", () => {
	// Act
	const next = applyRebase(
		RECORD,
		planRebase(RECORD, atV8("changed")),
		new Map(),
	);

	// Assert
	expect(next).toEqual({
		baseVersion: "v8",
		entries: RECORD.entries,
		series: {},
	});
});

test("thousands of series edits to one attribute keep exactly those whose component the target holds", () => {
	// Act
	const next = applyRebase(RECORD, planRebase(RECORD, atV8("same")), new Map());

	// Assert
	expect(Object.keys(next?.series.generators?.p_max_pu ?? {})).toEqual(KEPT);
	expect(Object.keys(next?.values?.generators?.p_max_pu ?? {})).toEqual(KEPT);
});

test("a series edit to a component the target no longer holds is dropped as gone", () => {
	// Act
	const rebase = planRebase(RECORD, atV8("same"));

	// Assert
	const gone = rebase.series.find((item) => item.key.component === "G1");
	expect(gone).toMatchObject({ outcome: "dropped", dropped: "component-gone" });
});

test("a series edit to a component the draft itself deletes is left out uncounted", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "G1",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { G1: { "0": "0.5" } } } },
	};

	// Act
	const rebase = planRebase(record, atV8("same"));
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
	expect(seriesLeftOutCounts(rebase, new Map())).toEqual(new Map());
	expect(next).toBeUndefined();
});

test("a series edit to a component the draft deletes is left out even when the target still holds it", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "G0",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { G0: { "0": "0.5" } } } },
	};

	// Act
	const rebase = planRebase(record, atV8("same"));

	// Assert
	expect(rebase.series[0]).toMatchObject({
		outcome: "dropped",
		dropped: "already-deleted",
	});
	expect(applyRebase(record, rebase, new Map())?.series).toEqual({});
});

test("a series edit to a component the draft deletes is left out uncounted even when the time axis changed", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "G0",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { G0: { "0": "0.5" } } } },
	};

	// Act
	const rebase = planRebase(record, atV8("changed"));

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
	expect(seriesLeftOutCounts(rebase, new Map())).toEqual(new Map());
});

const CASCADE: DraftRecord = {
	baseVersion: "v7",
	entries: [
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [
				{ type: "generators", name: "G" },
				{ type: "loads", name: "L" },
			],
		},
	],
	series: { generators: { p_max_pu: { G: { "0": "0.5" } } } },
};

function cascadeAtV8(generatorBus: string): AtVersion {
	return {
		target: "v8",
		axis: axisFingerprint(["a", "b"]),
		components: new Map([
			["buses", [{ component_type: "Bus", name: "B" } as ComponentBody]],
			[
				"generators",
				[
					{
						component_type: "Generator",
						name: "G",
						bus: generatorBus,
					} as ComponentBody,
				],
			],
			[
				"loads",
				[{ component_type: "Load", name: "L", bus: "B" } as ComponentBody],
			],
		]),
		series: {
			axis: "same",
			changed: new Map([
				[
					seriesId({
						type: "generators",
						attribute: "p_max_pu",
						component: "G",
					}),
					false,
				],
			]),
		},
	};
}

test("a series edit to a component a cascade delete takes is left out while the target still refers it to the cascade's root", () => {
	// Act
	const rebase = planRebase(CASCADE, cascadeAtV8("B"));

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
});

test("a series edit to a component the target moved off the cascade's root is kept", () => {
	// Act
	const rebase = planRebase(CASCADE, cascadeAtV8("B2"));

	// Assert
	expect(rebase.series[0]).toMatchObject({ outcome: "carried" });
});

test("a series edit to a component that reaches the cascade's root only through another taken referrer is left out", () => {
	// Arrange
	const atV8 = cascadeAtV8("L");

	// Act
	const rebase = planRebase(CASCADE, atV8);

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
});
