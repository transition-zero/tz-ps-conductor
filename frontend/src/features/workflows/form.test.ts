import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { expect, test } from "vitest";
import {
	addFinishedWhen,
	buildFrameNode,
	buildNodeId,
	duplicateNode,
	findFrameNameClash,
	findMoveGap,
	findNameClash,
	findNode,
	findPlace,
	functionBlock,
	functionOf,
	type Gap,
	insertNode,
	listIds,
	moveTo,
	moveToGap,
	ROOT,
	removeFinishedWhen,
	removeNode,
	renameNode,
	renameVariable,
	resolveGap,
	setArgument,
	setFinishedWhen,
	setFrameField,
	updateNode,
} from "@/features/workflows/form";
import {
	ADD_GAS,
	conditionNode,
	RAISE_GAS,
	TOP_UP_GAS,
} from "@/test/workflows";

test("names the deleted step as the start of a for each whose start is null", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{ kind: "step" as const, id: "load", step: "workflow.load" },
			{
				kind: "for_each" as const,
				id: "each",
				items: { $var: "base" },
				start: null,
				body: [],
			},
		],
	};

	// Act
	const removal = removeNode(form, "load", () => true);

	// Assert
	expect(removal).toEqual({
		form: {
			...form,
			steps: [{ ...form.steps[1], start: { $output: "load" } }],
		},
	});
});

test("drops a keyword of the input's name when it writes the input", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step" as const,
				id: "sum",
				step: "extra.combine",
				input: 1,
				keywords: { values: 2, label: "x" },
			},
		],
	};

	// Act
	const next = setArgument(form, "sum", "values", 3, true);

	// Assert
	expect(next.steps[0]).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		input: 3,
		keywords: { label: "x" },
	});
});

const step = (id: string, name = "workflow.calculate") => ({
	kind: "step" as const,
	id,
	step: name,
});

const BODY = { owner: "raise-loop", branch: "body" } as const;

const loopOf = (form: WorkflowForm, id = "raise-loop") =>
	findNode(form, id) as WorkflowLoopUntilNode;

test("places a node at the start, between and at the end of a block", () => {
	// Act
	const first = insertNode(RAISE_GAS, { block: ROOT, index: 0 }, step("a"));
	const between = insertNode(first, { block: ROOT, index: 2 }, step("b"));
	const last = insertNode(between, { block: ROOT, index: 5 }, step("c"));

	// Assert
	expect(last.steps.map((node) => "id" in node && node.id)).toEqual([
		"a",
		"load",
		"b",
		"raise-loop",
		"save",
		"c",
	]);
});

test("keeps a loop's test after the node it followed when a node is added after it", () => {
	// Act
	const next = insertNode(RAISE_GAS, { block: BODY, index: 1 }, step("new"));

	// Assert
	expect(
		loopOf(next).body.map((node) => ("id" in node ? node.id : node.kind)),
	).toEqual(["solve", "finished_when", "new", "raise"]);
});

test("moves a node into a loop body and out of it", () => {
	// Act
	const into = moveTo(RAISE_GAS, "save", { block: BODY, index: 2 });
	const out = moveTo(into, "save", { block: ROOT, index: 0 });

	// Assert
	expect(into.steps.map((node) => "id" in node && node.id)).toEqual([
		"load",
		"raise-loop",
	]);
	expect(loopOf(into).body.map((node) => "id" in node && node.id)).toEqual([
		"solve",
		false,
		"raise",
		"save",
	]);
	expect(listIds(out)).toEqual([
		"save",
		"load",
		"raise-loop",
		"solve",
		"raise",
	]);
});

test("does not move a frame into itself", () => {
	// Act
	const next = moveTo(RAISE_GAS, "raise-loop", { block: BODY, index: 0 });

	// Assert
	expect(next).toBe(RAISE_GAS);
});

test("counts a drop below the node's own place before it is taken out", () => {
	// Act
	const next = moveTo(RAISE_GAS, "load", { block: ROOT, index: 2 });

	// Assert
	expect(next.steps.map((node) => "id" in node && node.id)).toEqual([
		"raise-loop",
		"load",
		"save",
	]);
});

test("duplicates a loop with its test reading the copy's steps", () => {
	// Act
	const { form, id } = duplicateNode(RAISE_GAS, "raise-loop");

	// Assert
	expect(id).toBe("raise-loop-2");
	expect(listIds(form)).toEqual([
		"load",
		"raise-loop",
		"solve",
		"raise",
		"raise-loop-2",
		"solve-2",
		"raise-2",
		"save",
	]);
	expect(loopOf(form, "raise-loop-2").body[1]).toEqual({
		kind: "finished_when",
		condition: { $output: "solve-2", attributes: ["is_feasible"] },
		value: { $output: "solve-2", attributes: ["network"] },
	});
});

test("names an id from a step name, apart from the ids taken", () => {
	// Arrange
	const taken = { ...RAISE_GAS, steps: [step("update-component")] };

	// Act
	const ids = [
		buildNodeId(RAISE_GAS, "workflow.update_component"),
		buildNodeId(taken, "workflow.update_component"),
		buildNodeId(RAISE_GAS, "9x"),
		buildNodeId(RAISE_GAS, "___"),
	];

	// Assert
	expect(ids).toEqual(["update-component", "update-component-2", "x", "step"]);
});

test("removes a loop and everything in it, pinning the node after it", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			"id" in node && node.id === "save" ? step("save", "workflow.save") : node,
		),
	};

	// Act
	const removal = removeNode(form, "raise-loop", () => true);

	// Assert
	expect(removal).toEqual({
		form: {
			...form,
			steps: [
				form.steps[0],
				{ ...step("save", "workflow.save"), input: { $output: "raise-loop" } },
			],
		},
	});
});

test("refuses to remove a node a loop after it reads by position", () => {
	// Act
	const removal = removeNode(RAISE_GAS, "load", () => true);

	// Assert
	expect(removal).toEqual({ blockedBy: "raise-loop" });
});

test("removes a node before an If whose branches read an earlier step by name", () => {
	// Arrange
	const reading = (id: string): WorkflowNode => ({
		kind: "call",
		id,
		function: "add-gas",
		arguments: { net: { $output: "load" }, mw: 1 },
	});
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			TOP_UP_GAS.steps[0] as WorkflowNode,
			step("change", "workflow.change"),
			conditionNode("choose", true, [reading("a")], [reading("b")]),
		],
	};

	// Act
	const removal = removeNode(form, "change", () => true);

	// Assert
	expect("form" in removal).toBe(true);
});

test("renames a node and every read of it", () => {
	// Act
	const next = renameNode(RAISE_GAS, "solve", "run");

	// Assert
	expect(listIds(next)).toEqual(["load", "raise-loop", "run", "raise", "save"]);
	expect(loopOf(next).body[1]).toEqual({
		kind: "finished_when",
		condition: { $output: "run", attributes: ["is_feasible"] },
		value: { $output: "run", attributes: ["network"] },
	});
});

const bodyOf = (form: WorkflowForm, id = "raise-loop") =>
	loopOf(form, id).body.map((node) => ("id" in node ? node.id : node.kind));

const withBody = (body: WorkflowLoopUntilNode["body"]): WorkflowForm => ({
	...RAISE_GAS,
	steps: RAISE_GAS.steps.map((node) =>
		node.kind === "loop_until" ? { ...node, body } : node,
	),
});

test("keeps a loop's test after the node it followed when that node is dragged down", () => {
	// Arrange
	const [, finished] = loopOf(RAISE_GAS).body;
	if (finished === undefined) throw new Error("RAISE_GAS has a test");
	const form = withBody([step("a"), finished, step("b"), step("c")]);

	// Act
	const dragged = moveTo(form, "a", { block: BODY, index: 2 });

	// Assert
	expect(bodyOf(dragged)).toEqual(["b", "a", "finished_when", "c"]);
});

test("keeps a loop's test in its place when the node it followed is dragged out", () => {
	// Act
	const dragged = moveTo(RAISE_GAS, "solve", { block: ROOT, index: 0 });

	// Assert
	expect(bodyOf(dragged)).toEqual(["finished_when", "raise"]);
});

test("finds the place of a gap by the node above it, and no place once that node is gone", () => {
	// Arrange
	const gap = { block: BODY, after: "solve" };
	const moved = moveTo(RAISE_GAS, "solve", { block: ROOT, index: 0 });

	// Act
	const places = [
		resolveGap(RAISE_GAS, gap),
		resolveGap(RAISE_GAS, { block: BODY, after: null }),
		resolveGap(moved, gap),
		resolveGap(RAISE_GAS, {
			block: { owner: "gone", branch: "body" },
			after: null,
		}),
	];

	// Assert
	expect(places).toEqual([
		{ block: BODY, index: 1 },
		{ block: BODY, index: 0 },
		undefined,
		undefined,
	]);
});

test("finds no place for a gap whose owner lies outside its function", () => {
	// Arrange
	const gap: Gap = {
		block: { function: "add-gas", owner: "top-up-loop", branch: "body" },
		after: null,
	};
	const moved = moveToGap(TOP_UP_GAS, "add-gas-change", gap);

	// Act
	const place = resolveGap(TOP_UP_GAS, gap);

	// Assert
	expect(place).toBeUndefined();
	expect(moved).toEqual(TOP_UP_GAS);
});

test("moves a function's step into a loop beside it and stops at the function's edge", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				steps: [
					...ADD_GAS.steps,
					{
						kind: "loop_until",
						id: "add-gas-loop",
						max_passes: 2,
						on_limit: "stop",
						body: [
							{ kind: "step", id: "add-gas-solve", step: "workflow.solve" },
						],
					},
				],
			},
		],
	};
	const down = findMoveGap(form, "add-gas-change", 1);

	// Act
	const moved =
		down === undefined ? form : moveToGap(form, "add-gas-change", down);

	// Assert
	expect(findPlace(moved, "add-gas-change")?.block).toEqual({
		function: "add-gas",
		owner: "add-gas-loop",
		branch: "body",
	});
	expect(findMoveGap(form, "add-gas-change", -1)).toBeUndefined();
});

test("names a new node apart from an id a read still names", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [{ ...step("save", "workflow.save"), input: { $output: "load" } }],
	};

	// Act
	const id = buildNodeId(form, "workflow.load");

	// Assert
	expect(id).toBe("load-2");
});

test("counts on from a copied id's own number", () => {
	// Arrange
	const form = { ...RAISE_GAS, steps: [step("solve"), step("solve-2")] };

	// Act
	const id = buildNodeId(form, "solve-2");

	// Assert
	expect(id).toBe("solve-3");
});

test("names no node whose output the generated code would give an input's name", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		variables: [{ name: "seed_output", type: "float", default: 1 }],
		steps: [],
	};

	// Act
	const id = buildNodeId(form, "seed");
	const clash = findNameClash(form, "seed", "step");

	// Assert
	expect(id).toBe("seed-2");
	expect(clash).toEqual({
		name: "seed_output",
		holder: { kind: "input", name: "seed_output" },
	});
});

test("names no loop whose pass the generated code would call as another loop's", () => {
	// Act
	const clashes = [
		findNameClash(RAISE_GAS, "current", "loop_until"),
		findNameClash(RAISE_GAS, "current", "step"),
		findNameClash(RAISE_GAS, "raise-loop", "step", "raise-loop"),
		findNameClash(RAISE_GAS, "raise-loop", "step"),
		findNameClash(RAISE_GAS, "if", "step"),
	];

	// Assert
	expect(clashes).toEqual([
		{ name: "current_pass", holder: { kind: "pass" } },
		undefined,
		undefined,
		{ name: "raise_loop_output", holder: { kind: "node", id: "raise-loop" } },
		undefined,
	]);
});

const readingPrevious = (
	attribute: string,
	variables: WorkflowForm["variables"] = RAISE_GAS.variables,
): WorkflowForm => ({
	...RAISE_GAS,
	variables,
	steps: RAISE_GAS.steps.map((node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: node.body.map((held) =>
						held.kind === "finished_when"
							? {
									...held,
									condition: {
										$previous: { $output: "solve", attributes: [attribute] },
									},
								}
							: held,
					),
				}
			: node,
	),
});

test("names no step whose read in a loop's test the generated code would give an input's name", () => {
	// Arrange
	const form = readingPrevious("is_feasible", [
		...RAISE_GAS.variables,
		{ name: "previous_run_is_feasible", type: "bool", default: true },
	]);

	// Act
	const clash = findNameClash(form, "run", "step", "solve");

	// Assert
	expect(clash).toEqual({
		name: "previous_run_is_feasible",
		holder: { kind: "input", name: "previous_run_is_feasible" },
	});
});

test("names no node whose output the generated code would give a loop test's read", () => {
	// Arrange
	const form = readingPrevious("output");

	// Act
	const id = buildNodeId(form, "previous-solve");
	const clash = findNameClash(form, "previous-solve", "step");

	// Assert
	expect(id).toBe("previous-solve-2");
	expect(clash).toEqual({
		name: "previous_solve_output",
		holder: { kind: "previous", loop: "raise-loop" },
	});
});

test("names a loop's copy apart from the names its tests' reads of the pass before take", () => {
	// Arrange
	const form = readingPrevious("is_feasible", [
		...RAISE_GAS.variables,
		{ name: "previous_solve_2_is_feasible", type: "bool", default: true },
	]);

	// Act
	const { form: copied } = duplicateNode(form, "raise-loop");

	// Assert
	expect(listIds(copied)).toEqual([
		"load",
		"raise-loop",
		"solve",
		"raise",
		"raise-loop-2",
		"solve-3",
		"raise-2",
		"save",
	]);
	expect(loopOf(copied, "raise-loop-2").body[1]).toHaveProperty("condition", {
		$previous: { $output: "solve-3", attributes: ["is_feasible"] },
	});
});

test("names each node of a copy apart from the names the copy's other nodes take", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			{ kind: "step", id: "solve", step: "workflow.solve" },
			{ kind: "step", id: "previous-solve", step: "workflow.solve" },
			{
				kind: "step",
				id: "reader",
				step: "workflow.solve",
				input: { $output: "previous-solve-2" },
			},
			{
				kind: "loop_until",
				id: "loop",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{ kind: "step", id: "solve-2", step: "workflow.solve" },
					{
						kind: "finished_when",
						condition: {
							$previous: { $output: "solve-2", attributes: ["output"] },
						},
						value: { $output: "solve-2" },
					},
					{ kind: "step", id: "previous-solve-4", step: "workflow.solve" },
				],
			},
		],
	};

	// Act
	const { form: copied } = duplicateNode(form, "loop");

	// Assert
	expect(listIds(copied).slice(-3)).toEqual([
		"loop-2",
		"solve-3",
		"previous-solve-5",
	]);
});

test("renames only the reads of an input, not a mapping that also holds `$var`", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step" as const,
				id: "sum",
				step: "extra.combine",
				keywords: {
					price: { $var: "gas_price" },
					tagged: { $var: "gas_price", unit: "EUR" },
					nested: [{ $add: { $var: "gas_price" } }],
				},
			},
		],
	};

	// Act
	const next = renameVariable(form, "gas_price", "fuel_price");

	// Assert
	expect(next.steps[0]).toMatchObject({
		keywords: {
			price: { $var: "fuel_price" },
			tagged: { $var: "gas_price", unit: "EUR" },
			nested: [{ $add: { $var: "fuel_price" } }],
		},
	});
});

const raiseLoop = (form: WorkflowForm) =>
	findNode(form, "raise-loop") as WorkflowLoopUntilNode;

test("builds a loop, a for each and an If under free ids", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps,
			{
				kind: "loop_until" as const,
				id: "loop",
				max_passes: 3,
				on_limit: "stop" as const,
				body: [],
			},
		],
	};

	// Act
	const loop = buildFrameNode(form, "loop_until");
	const each = buildFrameNode(form, "for_each");
	const branch = buildFrameNode(form, "condition");

	// Assert
	expect(loop).toEqual({
		kind: "loop_until",
		id: "loop-2",
		max_passes: 10,
		on_limit: "stop",
		body: [],
	});
	expect(each).toEqual({ kind: "for_each", id: "each", items: null, body: [] });
	expect(branch).toEqual(conditionNode("branch", null, []));
});

test("sets a loop's pass limit and what it does at the limit", () => {
	// Act
	const form = setFrameField(
		setFrameField(RAISE_GAS, "raise-loop", "max_passes", 12),
		"raise-loop",
		"on_limit",
		"continue",
	);

	// Assert
	expect(raiseLoop(form)).toMatchObject({
		max_passes: 12,
		on_limit: "continue",
	});
	expect(
		setFrameField(RAISE_GAS, "raise-loop", "items", { $var: "x" }),
	).toEqual(RAISE_GAS);
});

test("sets a for each's items and start, and removes its start", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [{ kind: "for_each" as const, id: "each", items: null, body: [] }],
	};

	// Act
	const set = setFrameField(
		setFrameField(form, "each", "items", { $output: "years" }),
		"each",
		"start",
		{ $var: "base" },
	);
	const removed = setFrameField(set, "each", "start", undefined);

	// Assert
	expect(findNode(set, "each")).toEqual({
		kind: "for_each",
		id: "each",
		items: { $output: "years" },
		start: { $var: "base" },
		body: [],
	});
	expect(findNode(removed, "each")).not.toHaveProperty("start");
});

test("places a new test after the last node it reads", () => {
	// Arrange
	const form = addFinishedWhen(RAISE_GAS, "raise-loop");

	// Act
	const placed = setFinishedWhen(form, "raise-loop", 1, {
		value: { $output: "raise" },
	});

	// Assert
	expect(raiseLoop(placed).body.map((node) => node.kind)).toEqual([
		"step",
		"finished_when",
		"step",
		"finished_when",
	]);
	expect(raiseLoop(placed).body[3]).toEqual({
		kind: "finished_when",
		condition: null,
		value: { $output: "raise" },
	});
});

test("keeps the tests in their order when one comes to read an earlier node", () => {
	// Arrange
	const form = setFinishedWhen(RAISE_GAS, "raise-loop", 0, {
		value: { $output: "raise" },
	});
	const added = addFinishedWhen(form, "raise-loop");

	// Act
	const placed = setFinishedWhen(added, "raise-loop", 1, {
		condition: { $output: "solve", attributes: ["is_feasible"] },
	});

	// Assert
	const tests = raiseLoop(placed).body.filter(
		(node) => node.kind === "finished_when",
	);
	expect(tests.map((test) => test.value)).toEqual([{ $output: "raise" }, null]);
	expect(raiseLoop(placed).body.at(-1)?.kind).toBe("finished_when");
});

test("keeps a test where it is when an edit makes it read an earlier node", () => {
	// Arrange
	const [solve, , raise] = raiseLoop(RAISE_GAS).body;
	const passed = {
		$compare: { left: { $pass_number: {} }, operator: ">=", right: 3 },
	};
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				...raiseLoop(RAISE_GAS),
				body: [
					solve as WorkflowNode,
					raise as WorkflowNode,
					{
						kind: "finished_when",
						condition: passed,
						value: { $loop_input: {} },
					},
				],
			},
		],
	};

	// Act
	const edited = setFinishedWhen(form, "raise-loop", 0, {
		condition: {
			$all: [passed, { $output: "solve", attributes: ["is_feasible"] }],
		},
	});

	// Assert
	expect(raiseLoop(edited).body.map((node) => node.kind)).toEqual([
		"step",
		"step",
		"finished_when",
	]);
});

test("adds a test with nothing in it at the end of the body", () => {
	// Act
	const form = addFinishedWhen(RAISE_GAS, "raise-loop");

	// Assert
	expect(raiseLoop(form).body.at(-1)).toEqual({
		kind: "finished_when",
		condition: null,
		value: null,
	});
	expect(raiseLoop(form).body).toHaveLength(4);
});

test("gives a loop with no test its first test", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "loop_until" as const,
				id: "raise-loop",
				max_passes: 10,
				on_limit: "stop" as const,
				body: [{ kind: "step" as const, id: "solve", step: "workflow.solve" }],
			},
		],
	};

	// Act
	const set = setFinishedWhen(form, "raise-loop", 0, {
		condition: { $output: "solve", attributes: ["is_feasible"] },
	});

	// Assert
	expect(raiseLoop(set).body[1]).toEqual({
		kind: "finished_when",
		condition: { $output: "solve", attributes: ["is_feasible"] },
		value: null,
	});
});

test("removes a test, but not the last one", () => {
	// Arrange
	const form = addFinishedWhen(RAISE_GAS, "raise-loop");

	// Act
	const removed = removeFinishedWhen(form, "raise-loop", 0);

	// Assert
	expect(raiseLoop(removed).body).toEqual([
		raiseLoop(RAISE_GAS).body[0],
		raiseLoop(RAISE_GAS).body[2],
		{ kind: "finished_when", condition: null, value: null },
	]);
	expect(removeFinishedWhen(RAISE_GAS, "raise-loop", 0)).toEqual(RAISE_GAS);
});

test("finds a node inside a function", () => {
	// Act
	const node = findNode(TOP_UP_GAS, "add-gas-change");
	const place = findPlace(TOP_UP_GAS, "add-gas-change");

	// Assert
	expect(node?.kind).toBe("step");
	expect(place?.block).toEqual({
		function: "add-gas",
		owner: null,
		branch: "steps",
	});
	expect(functionOf(TOP_UP_GAS, "add-gas-change")).toBe("add-gas");
	expect(functionOf(TOP_UP_GAS, "top-up")).toBeUndefined();
});

test("lists a function's ids after the workflow's", () => {
	// Act
	const ids = listIds(TOP_UP_GAS);

	// Assert
	expect(ids).toEqual([
		"load",
		"head-start",
		"top-up-loop",
		"top-up-solve",
		"top-up",
		"add-gas-change",
	]);
});

test("updates and removes a node inside a function", () => {
	// Act
	const updated = updateNode(TOP_UP_GAS, "add-gas-change", (node) => ({
		...node,
		id: "grow",
	}));
	const removal = removeNode(updated, "grow", () => true);

	// Assert
	expect(updated.functions?.[0]?.steps[0]).toMatchObject({ id: "grow" });
	expect(updated.steps).toEqual(TOP_UP_GAS.steps);
	expect(removal).toEqual({
		form: {
			...TOP_UP_GAS,
			functions: [{ ...ADD_GAS, steps: [] }],
		},
	});
});

test("names a call that read the removed node", () => {
	// Act
	const removal = removeNode(TOP_UP_GAS, "load", () => true);

	// Assert
	expect(removal).toMatchObject({
		form: {
			steps: [
				{ id: "head-start", input: { $output: "load" } },
				{ id: "top-up-loop" },
			],
		},
	});
});

test("leaves a call that names its network without an input when the node above goes", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: TOP_UP_GAS.steps.map((node) =>
			node.kind === "call"
				? {
						...node,
						arguments: { net: { $output: "load" }, mw: 10 },
					}
				: node,
		),
	};

	// Act
	const removal = removeNode(form, "load", () => true);

	// Assert
	if (!("form" in removal)) throw new Error("the delete was refused");
	expect(findNode(removal.form, "head-start")).not.toHaveProperty("input");
});

test("takes a function step's id as taken", () => {
	// Act
	const id = buildNodeId(TOP_UP_GAS, "add-gas-change");

	// Assert
	expect(id).toBe("add-gas-change-2");
});

test("finds a clash with a function's name", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [{ ...ADD_GAS, name: "seed-output" }],
	};

	// Act
	const clash = findNameClash(form, "seed", "step");

	// Assert
	expect(clash).toEqual({
		name: "seed_output",
		holder: { kind: "function", name: "seed-output" },
	});
});

test("finds a clash with a function's parameter", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				parameters: [
					...ADD_GAS.parameters,
					{ name: "change_output", type: "float" },
				],
			},
		],
	};

	// Act
	const clash = findNameClash(form, "change", "step");
	const id = buildNodeId(form, "workflow.change");

	// Assert
	expect(clash).toEqual({
		name: "change_output",
		holder: { kind: "parameter", name: "change_output", function: "add-gas" },
	});
	expect(id).toBe("change-2");
});

test("finds a frame's name that a function's parameter holds", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		steps: [],
		functions: [
			{
				...ADD_GAS,
				parameters: [{ name: "loop_input", type: "float" }],
				steps: [],
			},
		],
	};

	// Act
	const clash = findFrameNameClash(form, "loop_until");

	// Assert
	expect(clash).toEqual({
		name: "loop_input",
		holder: { kind: "parameter", name: "loop_input", function: "add-gas" },
	});
});

test("moves no node across a function's edge", () => {
	// Act
	const into = moveTo(TOP_UP_GAS, "load", {
		block: functionBlock("add-gas"),
		index: 0,
	});
	const out = moveTo(TOP_UP_GAS, "add-gas-change", {
		block: ROOT,
		index: 0,
	});

	// Assert
	expect(into).toBe(TOP_UP_GAS);
	expect(out).toBe(TOP_UP_GAS);
});
