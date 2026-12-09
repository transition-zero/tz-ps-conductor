import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test, vi } from "vitest";
import {
	applyDeletePlan,
	planDeletes,
	type ReferenceGraph,
} from "@/features/components/delete-plan";
import type { Draft, DraftEntry } from "@/features/drafts/draft";

const comparisons = vi.hoisted(() => ({ count: 0 }));

// Counts the planner's comparisons of two components' keys.
vi.mock("@/features/drafts/draft", async (original) => {
	const actual = await original<typeof import("@/features/drafts/draft")>();
	return {
		...actual,
		sameKey: (...args: Parameters<typeof actual.sameKey>) => {
			comparisons.count += 1;
			return actual.sameKey(...args);
		},
	};
});

beforeEach(() => {
	comparisons.count = 0;
});

// Counts the passes over the draft's entries: each reads the type of the entry
// `watched` once, however the entries are copied between passes.
function passesOver<T extends object>(
	watched: T,
): {
	entry: T;
	passes: () => number;
} {
	let passes = 0;
	return {
		entry: new Proxy(watched, {
			get(target, property, receiver) {
				if (property === "type") passes += 1;
				return Reflect.get(target, property, receiver);
			},
		}),
		passes: () => passes,
	};
}

const LINES = 2000;

// A plan does a fixed amount of work for each line, not once per line for each other.
const PASSES = 50;
const COMPARISONS = LINES;

const required = (field: string) => ({
	type: "lines",
	field,
	pattern: null,
	typeFromField: null,
	required: true,
});

test("deleting a create two thousand struck lines point at reverts their ends in a few passes over the draft", () => {
	// Arrange
	const names = Array.from({ length: LINES }, (_, index) => `L${index}`);
	const graph: ReferenceGraph = {
		componentTypeOf: (token) => (token === "buses" ? "Bus" : "Line"),
		incoming: new Map([["buses", [required("bus0"), required("bus1")]]]),
		rows: new Map([
			[
				"lines",
				names.map(
					(name) =>
						({
							component_type: "Line",
							name,
							bus0: "A",
							bus1: "B",
						}) as ComponentBody,
				),
			],
		]),
	};
	const create = passesOver<DraftEntry>({
		op: "create",
		type: "buses",
		name: "Z",
		id: "z",
		body: {},
	});
	const draft: Draft = {
		baseVersion: "v7",
		entries: [
			create.entry,
			...names.map(
				(name): DraftEntry => ({
					op: "update",
					type: "lines",
					name,
					patch: { bus0: "Z" },
					before: { bus0: "A" },
				}),
			),
			{
				op: "delete",
				type: "buses",
				name: "B",
				cascade: true,
				referrers: names.map((name) => ({ type: "lines", name })),
			},
		],
	};

	// Act
	const plan = planDeletes(
		draft,
		[{ key: { type: "buses", name: "Z" }, created: true, id: "z" }],
		graph,
	);
	const next = applyDeletePlan(draft, plan, (each) => each);

	// Assert
	expect(create.passes()).toBeLessThanOrEqual(PASSES);
	expect(comparisons.count).toBeLessThanOrEqual(COMPARISONS);
	expect(plan.reverts).toHaveLength(LINES);
	expect(next.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: names.map((name) => ({ type: "lines", name })),
		},
	]);
});

test("deleting a create a struck row's typed reference names reverts the row's type with its value", () => {
	// Arrange
	const typed = {
		type: "shapes",
		field: "idx",
		pattern: null,
		typeFromField: "component",
		required: true,
	};
	const graph: ReferenceGraph = {
		componentTypeOf: (token) =>
			({ buses: "Bus", generators: "Generator" })[token] ?? "Shape",
		incoming: new Map([
			["buses", [typed]],
			["generators", [typed]],
		]),
		rows: new Map([
			[
				"shapes",
				[
					{
						component_type: "Shape",
						name: "S",
						component: "Generator",
						idx: "G0",
					} as ComponentBody,
				],
			],
		]),
	};
	const held: DraftEntry = {
		op: "delete",
		type: "generators",
		name: "G0",
		cascade: true,
		referrers: [{ type: "shapes", name: "S" }],
	};
	const draft: Draft = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "N", id: "n", body: {} },
			{
				op: "update",
				type: "shapes",
				name: "S",
				patch: { component: "Bus", idx: "N" },
				before: { component: "Generator", idx: "G0" },
			},
			held,
		],
	};

	// Act
	const plan = planDeletes(
		draft,
		[{ key: { type: "buses", name: "N" }, created: true, id: "n" }],
		graph,
	);
	const next = applyDeletePlan(draft, plan, (each) => each);

	// Assert
	expect(next.entries).toEqual([held]);
});

test("deleting a bus with a line renamed in the draft also deletes the row naming the line's new name", () => {
	// Arrange
	const graph: ReferenceGraph = {
		componentTypeOf: (token) =>
			({ buses: "Bus", lines: "Line" })[token] ?? "Shape",
		incoming: new Map([
			["buses", [required("bus0")]],
			[
				"lines",
				[
					{
						type: "shapes",
						field: "line",
						pattern: null,
						typeFromField: null,
						required: true,
					},
				],
			],
		]),
		rows: new Map([
			[
				"lines",
				[{ component_type: "Line", name: "T0", bus0: "N" } as ComponentBody],
			],
			[
				"shapes",
				[{ component_type: "Shape", name: "S", line: "T0" } as ComponentBody],
			],
		]),
	};
	const draft: Draft = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "lines",
				name: "T0",
				patch: { name: "T1" },
				before: { name: "T0" },
			},
			{
				op: "update",
				type: "shapes",
				name: "S",
				patch: { line: "T1" },
				before: { line: "T0" },
			},
		],
	};
	const roots = [
		{ key: { type: "buses", name: "N" }, created: false },
		{ key: { type: "lines", name: "T0" }, created: false },
	];

	// Act
	const plans = [roots, [...roots].reverse()].map((each) =>
		planDeletes(draft, each, graph),
	);

	// Assert
	for (const plan of plans) {
		expect(plan.rows.map(({ type, name }) => [type, name])).toEqual(
			expect.arrayContaining([
				["lines", "T0"],
				["shapes", "S"],
			]),
		);
		expect(
			plan.deletes.flatMap(({ key, referrers }) => [key, ...referrers]),
		).toContainEqual({ type: "shapes", name: "S" });
	}
});

test("deleting a create takes a create it strikes out of the held delete that lists it, so a later row of that name is live", () => {
	// Arrange
	const graph: ReferenceGraph = {
		componentTypeOf: (token) => (token === "buses" ? "Bus" : "Line"),
		incoming: new Map([["buses", [required("bus0"), required("bus1")]]]),
		rows: new Map([
			[
				"lines",
				[
					{
						component_type: "Line",
						name: "L1",
						bus0: "B2",
						bus1: "B1",
					} as ComponentBody,
				],
			],
		]),
	};
	const draft: Draft = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "nB1", id: "nb1", body: {} },
			{
				op: "create",
				type: "lines",
				name: "nL1",
				id: "nl1",
				body: { bus0: "nB1", bus1: "B2" },
			},
			{
				op: "delete",
				type: "buses",
				name: "B2",
				cascade: true,
				referrers: [
					{ type: "lines", name: "L1" },
					{ type: "lines", name: "nL1" },
				],
			},
		],
	};

	// Act
	const plan = planDeletes(
		draft,
		[{ key: { type: "buses", name: "nB1" }, created: true, id: "nb1" }],
		graph,
	);
	const next = applyDeletePlan(draft, plan, (each) => each);

	// Assert
	expect(plan.rows).toContainEqual(
		expect.objectContaining({ type: "lines", name: "nL1", unsaved: true }),
	);
	expect(next.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B2",
			cascade: true,
			referrers: [{ type: "lines", name: "L1" }],
		},
	]);
});

test("an unrelated delete does not merge a held delete into another through a live row the plan does not take", () => {
	// Arrange
	const graph: ReferenceGraph = {
		componentTypeOf: (token) =>
			({ buses: "Bus", generators: "Generator" })[token] ?? "Store",
		incoming: new Map([
			[
				"buses",
				[
					{
						type: "generators",
						field: "bus",
						pattern: null,
						typeFromField: null,
						required: true,
					},
				],
			],
			[
				"generators",
				[
					{
						type: "stores",
						field: "generator",
						pattern: null,
						typeFromField: null,
						required: true,
					},
				],
			],
		]),
		rows: new Map([
			[
				"generators",
				[
					{ component_type: "Generator", name: "G1", bus: "B2" },
					{ component_type: "Generator", name: "G3", bus: "B2" },
				] as ComponentBody[],
			],
			[
				"stores",
				[
					{ component_type: "Store", name: "S2", generator: "G3" },
				] as ComponentBody[],
			],
		]),
	};
	const held: DraftEntry[] = [
		{
			op: "delete",
			type: "buses",
			name: "B2",
			cascade: true,
			referrers: [{ type: "generators", name: "G1" }],
		},
		{
			op: "delete",
			type: "stores",
			name: "S2",
			cascade: false,
			referrers: [],
		},
	];
	const draft: Draft = { baseVersion: "v7", entries: held };

	// Act
	const plan = planDeletes(
		draft,
		[{ key: { type: "buses", name: "B1" }, created: false }],
		graph,
	);
	const next = applyDeletePlan(draft, plan, (each) => each);

	// Assert
	expect(next.entries).toEqual([
		...held,
		{
			op: "delete",
			type: "buses",
			name: "B1",
			cascade: false,
			referrers: [],
		},
	]);
});
