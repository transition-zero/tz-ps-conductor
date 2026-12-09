import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { overlayRows } from "@/features/drafts/draft";
import {
	type AtVersion,
	applyRebase,
	createsTaken,
	danglingAfter,
	planRebase,
	type ReferenceFields,
	seriesId,
	seriesLeftOutCounts,
} from "@/features/drafts/rebase";
import { afterBatch, type DraftRecord } from "@/features/drafts/record";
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
		references: new Map(),
		typed: new Map(),
		componentTypes: new Map(),
		scopes: new Map(),
		drafted: new Map(),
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

test("a Re-apply keeps a series removal whose component the target holds, and drops one it does not", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G0: true, G1: true } } },
	};

	// Act
	const next = applyRebase(record, planRebase(record, atV8("same")), new Map());

	// Assert
	expect(next).toEqual({
		baseVersion: "v8",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G0: true } } },
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});
});

test("a Re-apply leaves out a series removal where the target holds a scalar, which the removal would unset", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G0: true, G2: true } } },
	};
	const atVersion = atV8("same");
	const target: AtVersion = {
		...atVersion,
		components: new Map([
			[
				"generators",
				KEPT.map(
					(name) =>
						({
							component_type: "Generator",
							name,
							p_nom: 10,
							...(name === "G0" ? { p_max_pu: 0.9 } : {}),
						}) as ComponentBody,
				),
			],
		]),
	};

	// Act
	const rebase = planRebase(record, target);
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect(
		rebase.series.find((item) => item.key.component === "G0"),
	).toMatchObject({ outcome: "dropped", dropped: "scalar-at-target" });
	expect(next?.seriesRemoved).toEqual({
		generators: { p_max_pu: { G2: true } },
	});
});

test("a Re-apply flags a series removal whose series the target changed, as it flags an edit there", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G0: true } } },
	};
	const atVersion = atV8("same");
	const target: AtVersion = {
		...atVersion,
		series: {
			axis: "same",
			changed: new Map([
				[
					seriesId({
						type: "generators",
						attribute: "p_max_pu",
						component: "G0",
					}),
					true,
				],
			]),
		},
	};

	// Act
	const rebase = planRebase(record, target);

	// Assert
	expect(rebase.series).toEqual([
		expect.objectContaining({ outcome: "flagged", changed: "differs" }),
	]);
});

test("a Re-apply keeps a series removal across a changed time axis, as a removal holds no timestep, flagged as uncompared", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G0: true } } },
	};

	// Act
	const rebase = planRebase(record, atV8("changed"));
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect(rebase.series).toEqual([
		expect.objectContaining({ outcome: "flagged", changed: "unknown" }),
	]);
	expect(next?.seriesRemoved).toEqual({
		generators: { p_max_pu: { G0: true } },
	});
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

// As the descriptions declare them: a Shape's `idx` names a component of the type its
// `component` holds.
const SHAPE_IDX = {
	type: "shapes",
	field: "idx",
	pattern: null,
	typeFromField: "component",
};

const REFERENCES: ReferenceFields = new Map([
	[
		"buses",
		{
			componentType: "Bus",
			incoming: [
				{
					type: "generators",
					field: "bus",
					pattern: null,
					typeFromField: null,
				},
				{ type: "loads", field: "bus", pattern: null, typeFromField: null },
				{ type: "lines", field: "bus0", pattern: null, typeFromField: null },
				SHAPE_IDX,
			],
		},
	],
	["lines", { componentType: "Line", incoming: [SHAPE_IDX] }],
	[
		"carriers",
		{
			componentType: "Carrier",
			incoming: [
				{
					type: "generators",
					field: "carrier",
					pattern: null,
					typeFromField: null,
				},
			],
		},
	],
]);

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

function cascadeAtV8(generator: Record<string, string>): AtVersion {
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
						...generator,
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
		references: REFERENCES,
		typed: new Map(),
		componentTypes: new Map(),
		scopes: new Map(),
		drafted: new Map(),
	};
}

test("a series edit to a component a cascade delete takes is left out while the target's bus still names the cascade's root", () => {
	// Act
	const rebase = planRebase(CASCADE, cascadeAtV8({ bus: "B" }));

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
});

test("a series edit to a component the target moved off the cascade's root is kept", () => {
	// Act
	const rebase = planRebase(CASCADE, cascadeAtV8({ bus: "B2" }));

	// Assert
	expect(rebase.series[0]).toMatchObject({ outcome: "carried" });
});

test("a field that does not reference the root's type does not keep a component in the cascade, though it holds the root's name", () => {
	// Act
	const rebase = planRebase(CASCADE, cascadeAtV8({ bus: "B2", carrier: "B" }));

	// Assert
	expect(rebase.series[0]).toMatchObject({ outcome: "carried" });
});

test("a component the target moved off the cascade's root keeps its series through Save and is not drawn as deleted", () => {
	// Arrange
	const rebase = planRebase(CASCADE, cascadeAtV8({ bus: "B2" }));

	// Act
	const next = applyRebase(CASCADE, rebase, new Map());

	// Assert
	if (next === undefined) throw new Error("expected a draft");
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual(CASCADE.series);
	expect(
		overlayRows(component, "generators", "Generator", [
			{ component_type: "Generator", name: "G", bus: "B2" } as ComponentBody,
		])[0]?.status,
	).toBeUndefined();
});

const THROUGH: DraftRecord = {
	baseVersion: "v7",
	entries: [
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [
				{ type: "lines", name: "L" },
				{ type: "shapes", name: "S" },
			],
		},
	],
	series: { shapes: { p_max_pu: { S: { "0": "0.5" } } } },
};

function throughAtV8(heldType: string): AtVersion {
	return {
		target: "v8",
		axis: axisFingerprint(["a", "b"]),
		components: new Map([
			["buses", [{ component_type: "Bus", name: "B" } as ComponentBody]],
			[
				"lines",
				[{ component_type: "Line", name: "L", bus0: "B" } as ComponentBody],
			],
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: heldType,
						idx: "L",
					} as ComponentBody,
				],
			],
		]),
		series: { axis: "same", changed: new Map() },
		references: REFERENCES,
		typed: new Map(),
		componentTypes: new Map(),
		scopes: new Map(),
		drafted: new Map(),
	};
}

test("a series edit to a component that reaches the cascade's root only through another taken referrer is left out", () => {
	// Act
	const rebase = planRebase(THROUGH, throughAtV8("Line"));

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
});

test("a typed reference keeps a component in the cascade only while the type it holds is the taken component's", () => {
	// Act
	const rebase = planRebase(THROUGH, throughAtV8("Generator"));

	// Assert
	expect(rebase.series[0]?.dropped).toBeUndefined();
});

test("a component the target moved onto the cascade's root is taken by it: its series is left out of Save and it is drawn as deleted", () => {
	// Arrange
	const record: DraftRecord = {
		...CASCADE,
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "B",
				cascade: true,
				referrers: [{ type: "loads", name: "L" }],
			},
		],
	};
	const rebase = planRebase(record, cascadeAtV8({ bus: "B" }));

	// Act
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
	expect(seriesLeftOutCounts(rebase, new Map()).size).toBe(0);
	if (next === undefined) throw new Error("expected a draft");
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual({});
	expect(
		overlayRows(component, "generators", "Generator", [
			{ component_type: "Generator", name: "G", bus: "B" } as ComponentBody,
		])[0]?.status,
	).toBe("deleted");
});

// A plan passes over a type's rows a fixed number of times, not once per root or
// referrer.
const SWEEPS = 10;

// Counts the passes over `rows`: each reads the first row once, however it iterates.
function sweepsOver<T>(rows: T[]): { rows: T[]; sweeps: () => number } {
	let sweeps = 0;
	return {
		rows: new Proxy(rows, {
			get(target, property, receiver) {
				if (property === "0") sweeps += 1;
				return Reflect.get(target, property, receiver);
			},
		}),
		sweeps: () => sweeps,
	};
}

test("a cascade of twenty thousand referrers, half moved off its root, is planned in a few passes over the rows", () => {
	// Arrange
	const names = Array.from({ length: 20000 }, (_, index) => `G${index}`);
	const generators = sweepsOver(
		names.map(
			(name, index) =>
				({
					component_type: "Generator",
					name,
					bus: index % 2 === 0 ? "B" : "B2",
				}) as ComponentBody,
		),
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "B",
				cascade: true,
				referrers: names.map((name) => ({ type: "generators", name })),
			},
		],
		series: {},
	};
	const atVersion: AtVersion = {
		target: "v8",
		axis: axisFingerprint(["a", "b"]),
		components: new Map([
			["buses", [{ component_type: "Bus", name: "B" } as ComponentBody]],
			["generators", generators.rows],
		]),
		references: REFERENCES,
		typed: new Map(),
		componentTypes: new Map(),
		scopes: new Map(),
		drafted: new Map(),
	};

	// Act
	const rebase = planRebase(record, atVersion);

	// Assert
	expect(generators.sweeps()).toBeLessThanOrEqual(SWEEPS);
	const [item] = rebase.items;
	expect(item?.entry.op === "delete" && item.entry.referrers.length).toBe(
		10000,
	);
});

test("a component the draft moves off a cascade's root, which the target put on it, keeps its series edit: Save sends the move before the delete", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G",
				patch: { bus: "C" },
				before: { bus: "A" },
			},
			{
				op: "delete",
				type: "buses",
				name: "B",
				cascade: true,
				referrers: [{ type: "loads", name: "L" }],
			},
		],
		series: { generators: { p_max_pu: { G: { "0": "0.5" } } } },
	};
	const rebase = planRebase(record, cascadeAtV8({ bus: "B" }));

	// Act
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect(rebase.series[0]).toMatchObject({ outcome: "carried" });
	const deleted = rebase.items.find((item) => item.entry.op === "delete");
	expect(deleted?.entry.op === "delete" && deleted.entry.referrers).toEqual([
		{ type: "loads", name: "L" },
	]);
	if (next === undefined) throw new Error("expected a draft");
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual(record.series);
});

test("five hundred cascade deletes over twenty thousand referrers are planned in a few passes over the rows", () => {
	// Arrange
	const buses = Array.from({ length: 500 }, (_, index) => `B${index}`);
	const names = Array.from({ length: 20000 }, (_, index) => `G${index}`);
	const generators = sweepsOver(
		names.map(
			(name, index) =>
				({
					component_type: "Generator",
					name,
					bus: `B${index % 1000}`,
					carrier: "gas",
					p_nom: 10,
					marginal_cost: 3,
				}) as ComponentBody,
		),
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: buses.map((name) => ({
			op: "delete" as const,
			type: "buses",
			name,
			cascade: true,
			referrers: [],
		})),
		series: {},
	};
	const atVersion: AtVersion = {
		target: "v8",
		axis: axisFingerprint(["a", "b"]),
		components: new Map([
			[
				"buses",
				buses.map((name) => ({ component_type: "Bus", name }) as ComponentBody),
			],
			["generators", generators.rows],
		]),
		references: REFERENCES,
		typed: new Map(),
		componentTypes: new Map(),
		scopes: new Map(),
		drafted: new Map(),
	};

	// Act
	const rebase = planRebase(record, atVersion);

	// Assert
	expect(generators.sweeps()).toBeLessThanOrEqual(SWEEPS);
	const taken = rebase.items.reduce(
		(sum, item) =>
			sum + (item.entry.op === "delete" ? item.entry.referrers.length : 0),
		0,
	);
	expect(taken).toBe(10000);
});

test("a cascade takes a component the draft points at its root through a typed reference, under the type Apply keeps though the target retyped the component", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S",
				patch: { idx: "B" },
				before: { idx: "B0" },
			},
			{
				op: "delete",
				type: "buses",
				name: "B",
				cascade: true,
				referrers: [{ type: "shapes", name: "S" }],
			},
		],
		series: { shapes: { p_max_pu: { S: { "0": "0.5" } } } },
	};
	const atVersion: AtVersion = {
		...throughAtV8("Line"),
		components: new Map([
			["buses", [{ component_type: "Bus", name: "B" } as ComponentBody]],
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: "Line",
						idx: "B0",
					} as ComponentBody,
				],
			],
		]),
		typed: new Map([["shapes", [SHAPE_IDX]]]),
		drafted: new Map([
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: "Bus",
						idx: "B0",
					} as ComponentBody,
				],
			],
		]),
	};

	// Act
	const rebase = planRebase(record, atVersion);

	// Assert
	expect(rebase.items[0]?.entry).toMatchObject({
		patch: { idx: "B", component: "Bus" },
	});
	expect(rebase.items[1]?.entry).toMatchObject({
		referrers: [{ type: "shapes", name: "S" }],
	});
	expect(rebase.series[0]).toMatchObject({ dropped: "already-deleted" });
});

// The draft moves G onto the cascade's root and renames it to H, which the target
// holds.
const MOVED_AND_RENAMED: DraftRecord = {
	baseVersion: "v7",
	entries: [
		{
			op: "update",
			type: "generators",
			name: "G",
			patch: { bus: "B", name: "H" },
			before: { bus: "B2", name: "G" },
		},
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [{ type: "generators", name: "G" }],
		},
	],
	series: { generators: { p_max_pu: { G: { "0": "0.5" } } } },
};

function takenAtV8(): AtVersion {
	const atVersion = cascadeAtV8({ bus: "B2" });
	return {
		...atVersion,
		components: new Map([
			...atVersion.components,
			[
				"generators",
				[
					{ component_type: "Generator", name: "G", bus: "B2" },
					{ component_type: "Generator", name: "H", bus: "B3" },
				] as ComponentBody[],
			],
		]),
	};
}

const SAVED_G = [
	{ component_type: "Generator", name: "G", bus: "B2" } as ComponentBody,
];

test("dropping a rename onto a taken name drops its move onto a cascade's root: the cascade leaves the component, which keeps its series", () => {
	// Arrange
	const rebase = planRebase(MOVED_AND_RENAMED, takenAtV8());

	// Act
	const next = applyRebase(
		MOVED_AND_RENAMED,
		rebase,
		new Map([["generators/G", "drop"]]),
	);

	// Assert
	if (next === undefined) throw new Error("expected a draft");
	expect(next.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [{ type: "loads", name: "L" }],
		},
	]);
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual(MOVED_AND_RENAMED.series);
	expect(
		overlayRows(component, "generators", "Generator", SAVED_G)[0]?.status,
	).toBeUndefined();
});

test("keeping the old name lands the move onto a cascade's root: the cascade takes the component and its series", () => {
	// Arrange
	const rebase = planRebase(MOVED_AND_RENAMED, takenAtV8());

	// Act
	const next = applyRebase(
		MOVED_AND_RENAMED,
		rebase,
		new Map([["generators/G", "keep-name"]]),
	);

	// Assert
	if (next === undefined) throw new Error("expected a draft");
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual({});
	expect(
		overlayRows(component, "generators", "Generator", SAVED_G)[0]?.status,
	).toBe("deleted");
});

test("a series edit to a create dropped for its taken name is counted left out, though a cascade takes the target's component of that name", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "generators", name: "G", body: { bus: "B2" } },
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { generators: { p_max_pu: { G: { "0": "0.5" } } } },
	};
	const rebase = planRebase(record, cascadeAtV8({ bus: "B" }));

	// Act
	const counts = seriesLeftOutCounts(
		rebase,
		new Map([["generators/G", "drop"]]),
	);

	// Assert
	expect(counts).toEqual(new Map([["create-dropped", 1]]));
});

test("a cascade takes a component whose retype the target already holds, though the draft's base row held another type: Save writes the target's", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S",
				patch: { idx: "B", component: "Bus" },
				before: { idx: "B0", component: "Line" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { shapes: { p_max_pu: { S: { "0": "0.5" } } } },
	};
	const atVersion: AtVersion = {
		...throughAtV8("Line"),
		components: new Map([
			["buses", [{ component_type: "Bus", name: "B" } as ComponentBody]],
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: "Bus",
						idx: "B0",
					} as ComponentBody,
				],
			],
		]),
		typed: new Map([["shapes", [SHAPE_IDX]]]),
		drafted: new Map([
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: "Line",
						idx: "B0",
					} as ComponentBody,
				],
			],
		]),
	};
	const rebase = planRebase(record, atVersion);

	// Act
	const next = applyRebase(record, rebase, new Map());

	// Assert
	if (next === undefined) throw new Error("expected a draft");
	const component = { baseVersion: next.baseVersion, entries: next.entries };
	expect(afterBatch(next.series, component)).toEqual({});
	expect(
		overlayRows(component, "shapes", "Shape", [
			{
				component_type: "Shape",
				name: "S",
				component: "Bus",
				idx: "B0",
			} as ComponentBody,
		])[0]?.status,
	).toBe("deleted");
});

test("a create that requires a component a cascade takes is left out with its series, and said so", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "shapes",
				name: "S9",
				body: { component: "Line", idx: "L" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { shapes: { p_max_pu: { S9: { "0": "0.5" } } } },
	};
	const rebase = planRebase(record, throughAtV8("Generator"));

	// Act
	const next = applyRebase(record, rebase, new Map());

	// Assert
	expect([...createsTaken(rebase, new Map()).keys()]).toEqual(["shapes/S9"]);
	expect(seriesLeftOutCounts(rebase, new Map())).toEqual(
		new Map([["create-dropped", 1]]),
	);
	expect(next?.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [{ type: "lines", name: "L" }],
		},
	]);
	expect(next?.series).toEqual({});
});

test("a create that requires a component a cascade takes, renamed off a taken name, is left out with its series, and said so", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "generators", name: "G", body: { bus: "B" } },
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { generators: { p_max_pu: { G: { "0": "0.5" } } } },
	};
	const atVersion = cascadeAtV8({ bus: "B2" });
	const rebase = planRebase(record, {
		...atVersion,
		scopes: new Map([
			[
				"generators/G",
				{ incoming: [], componentType: "Generator", savedOf: () => undefined },
			],
		]),
	});
	const choices = new Map([["generators/G", "rename" as const]]);

	// Act
	const next = applyRebase(record, rebase, choices);

	// Assert
	expect([...createsTaken(rebase, choices).keys()]).toEqual(["generators/G"]);
	expect(seriesLeftOutCounts(rebase, choices)).toEqual(
		new Map([["create-dropped", 1]]),
	);
	expect(next?.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [{ type: "loads", name: "L" }],
		},
	]);
	expect(next?.series).toEqual({});
});

test("an update that points a saved component at a create a cascade takes names nothing once the create is left out", () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "shapes",
				name: "S9",
				body: { component: "Line", idx: "L" },
			},
			{
				op: "update",
				type: "shapes",
				name: "S",
				patch: { component: "Shape", idx: "S9" },
				before: { component: "Generator", idx: "L" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: {},
	};
	const atVersion: AtVersion = {
		...throughAtV8("Generator"),
		references: new Map([
			...REFERENCES,
			["shapes", { componentType: "Shape", incoming: [SHAPE_IDX] }],
		]),
		typed: new Map([["shapes", [SHAPE_IDX]]]),
	};

	// Act
	const rebase = planRebase(record, atVersion);

	// Assert
	expect([...createsTaken(rebase, new Map()).keys()]).toEqual(["shapes/S9"]);
	expect(danglingAfter(rebase, new Map())).toEqual(
		new Map([["shapes/S", [{ field: "idx", name: "S9", by: "shapes/S9" }]]]),
	);
});
