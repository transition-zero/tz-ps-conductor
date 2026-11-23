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
