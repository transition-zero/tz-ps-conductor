import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { expect, test } from "vitest";
import {
	findNode,
	functionBlock,
	ROOT,
	readCallInput,
} from "@/features/workflows/form";
import {
	addFunction,
	addParameter,
	findFunction,
	inlineCall,
	insertCall,
	insertNewFunction,
	listCallableFunctions,
	listCalls,
	listTakenFunctionNames,
	makeFunction,
	removeFunction,
	removeParameter,
	renameFunction,
	renameParameter,
	setCallInput,
	setParameterDefault,
	setParameterType,
	suggestFunctionName,
} from "@/features/workflows/functions";
import { buildSignatures } from "@/features/workflows/scope";
import {
	ADD_GAS,
	conditionNode,
	RAISE_GAS,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const SIGNATURES = buildSignatures(TOP_UP_GAS, TOP_UP_GAS_SIGNATURES);

const withoutCalls = (form: WorkflowForm): WorkflowForm => ({
	...form,
	steps: form.steps.filter((node) => node.kind === "step"),
});

const insertedNewFunction = (...args: Parameters<typeof insertNewFunction>) => {
	const added = insertNewFunction(...args);
	if ("blockedBy" in added || "clash" in added)
		throw new Error("the new function was refused");
	return added;
};

// `outer` calls add-gas from inside its own body.
const OUTER: WorkflowFunction = {
	name: "outer",
	parameters: [{ name: "net", type: "Network" }],
	steps: [
		{
			kind: "call",
			id: "outer-add",
			function: "add-gas",
			arguments: { mw: 5 },
		},
	],
	result: { $output: "outer-add" },
};

const withParameters = (
	...parameters: WorkflowFunction["parameters"]
): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [{ ...ADD_GAS, parameters }],
});

test("drops functions when the last one goes", () => {
	// Arrange
	const form = withoutCalls(TOP_UP_GAS);

	// Act
	const removal = removeFunction(form, "add-gas");

	// Assert
	expect("form" in removal && "functions" in removal.form).toBe(false);
	expect(removal).toEqual({
		form: { name: form.name, variables: form.variables, steps: form.steps },
	});
});

test("refuses to delete a function a call uses", () => {
	// Act
	const removal = removeFunction(TOP_UP_GAS, "add-gas");

	// Assert
	expect(removal).toEqual({ blockedBy: "head-start" });
});

test("renames a function and each call of it", () => {
	// Arrange
	const form = { ...TOP_UP_GAS, functions: [ADD_GAS, OUTER] };

	// Act
	const renamed = renameFunction(form, "add-gas", "grow-gas");

	// Assert
	expect(findFunction(renamed, "add-gas")).toBeUndefined();
	expect(findFunction(renamed, "grow-gas")?.steps).toEqual(ADD_GAS.steps);
	expect(listCalls(renamed, "grow-gas")).toEqual([
		"head-start",
		"top-up",
		"outer-add",
	]);
	expect(listCalls(renamed, "add-gas")).toEqual([]);
});

test("refuses a function name the workflow, an input, a loop's pass or another function holds", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		variables: [...TOP_UP_GAS.variables, { name: "gas_mw", type: "float" }],
		functions: [ADD_GAS, OUTER],
	};

	// Act
	const taken = listTakenFunctionNames(form, "outer");

	// Assert
	expect([...taken].sort()).toEqual([
		"add-gas",
		"base",
		"gas-mw",
		"mw",
		"net",
		"top-up-gas",
		"top-up-loop-pass",
	]);
});

test("names a new function apart from every function's parameters", () => {
	// Arrange
	const form = withParameters({ name: "function", type: "float" });

	// Act
	const name = suggestFunctionName(form);

	// Assert
	expect(name).toBe("function-2");
});

test("renames a parameter in the body, the result and each call", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [{ ...ADD_GAS, result: { $param: "mw" } }],
	};

	// Act
	const renamed = renameParameter(form, "add-gas", "mw", "size");

	// Assert
	const held = findFunction(renamed, "add-gas");
	expect(held?.parameters.map((parameter) => parameter.name)).toEqual([
		"net",
		"size",
	]);
	expect(findNode(renamed, "add-gas-change")).toMatchObject({
		keywords: { p_nom: { $add: { $param: "size" } } },
	});
	expect(held?.result).toEqual({ $param: "size" });
	expect(findNode(renamed, "head-start")).toMatchObject({
		arguments: { size: 10 },
	});
	expect(findNode(renamed, "top-up")).toEqual({
		kind: "call",
		id: "top-up",
		function: "add-gas",
		input: { $loop_input: {} },
		arguments: { size: 20 },
	});
});

test("refuses to remove a parameter a step reads", () => {
	// Act
	const removal = removeParameter(TOP_UP_GAS, "add-gas", "mw");

	// Assert
	expect(removal).toEqual({ blockedBy: "add-gas-change", by: "node" });
});

test("says the result reads a parameter only it reads", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [{ ...ADD_GAS, steps: [], result: { $param: "mw" } }],
	};

	// Act
	const removal = removeParameter(form, "add-gas", "mw");

	// Assert
	expect(removal).toEqual({ blockedBy: "add-gas", by: "result" });
});

test("removes a parameter and each call's argument of it", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				steps: [],
				result: { $param: "net" },
			},
		],
	};

	// Act
	const removal = removeParameter(form, "add-gas", "mw");

	// Assert
	if (!("form" in removal)) throw new Error("the removal was refused");
	expect(findFunction(removal.form, "add-gas")?.parameters).toEqual([
		{ name: "net", type: "Network" },
	]);
	expect(findNode(removal.form, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
	});
	expect(findNode(removal.form, "top-up")).toEqual({
		kind: "call",
		id: "top-up",
		function: "add-gas",
		input: { $loop_input: {} },
	});
});

test("drops each call's input when the first parameter stops being a Network", () => {
	// Act
	const retyped = setParameterType(TOP_UP_GAS, "add-gas", "net", "float");

	// Assert
	expect(findFunction(retyped, "add-gas")?.parameters[0]).toEqual({
		name: "net",
		type: "float",
	});
	expect(findNode(retyped, "top-up")).toEqual({
		kind: "call",
		id: "top-up",
		function: "add-gas",
		arguments: { mw: 20 },
	});
});

test("leaves a call giving no argument for the parameter that becomes the Network without an input", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			{
				name: "add-gas",
				parameters: [
					{ name: "constructor", type: "str", default: "x" },
					{ name: "mw", type: "float" },
				],
				steps: [],
				result: null,
			},
		],
		steps: [
			{
				kind: "call",
				id: "head-start",
				function: "add-gas",
				arguments: { mw: 20 },
			},
		],
	};

	// Act
	const retyped = setParameterType(form, "add-gas", "constructor", "Network");

	// Assert
	expect(findNode(retyped, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		arguments: { mw: 20 },
	});
});

test("moves a call's argument to its input when a Network comes first", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				parameters: [
					{ name: "scale", type: "float" },
					{ name: "net", type: "Network" },
				],
				steps: [],
				result: { $param: "net" },
			},
		],
		steps: [
			{
				kind: "call" as const,
				id: "head-start",
				function: "add-gas",
				arguments: { scale: 2, net: { $output: "load" } },
			},
		],
	};

	// Act
	const removal = removeParameter(form, "add-gas", "scale");
	const moved = setParameterDefault(form, "add-gas", "scale", 1);

	// Assert
	expect(
		"form" in removal ? findNode(removal.form, "head-start") : removal,
	).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		input: { $output: "load" },
	});
	expect(findFunction(moved, "add-gas")?.parameters).toEqual([
		{ name: "net", type: "Network" },
		{ name: "scale", type: "float", default: 1 },
	]);
	expect(findNode(moved, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		input: { $output: "load" },
		arguments: { scale: 2 },
	});
});

test("keeps a call's network by name when a default moves its Network parameter second", () => {
	// Arrange
	const form = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				parameters: [
					{ name: "net", type: "Network" },
					{ name: "other", type: "Network" },
				],
				steps: [],
				result: { $param: "net" },
			},
		],
		steps: [
			{
				kind: "call" as const,
				id: "head-start",
				function: "add-gas",
				input: { $output: "load" },
				arguments: { other: { $output: "load-b" } },
			},
		],
	};

	// Act
	const given = setParameterDefault(form, "add-gas", "net", null);

	// Assert
	expect(
		findFunction(given, "add-gas")?.parameters.map(({ name }) => name),
	).toEqual(["other", "net"]);
	expect(findNode(given, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		input: { $output: "load-b" },
		arguments: { net: { $output: "load" } },
	});
});

test("adds a parameter before those with a default", () => {
	// Arrange
	const form = withParameters(
		{ name: "net", type: "Network" },
		{ name: "value", type: "float" },
		{ name: "mw", type: "float", default: 10 },
	);

	// Act
	const added = addParameter(form, "add-gas");

	// Assert
	expect(findFunction(added, "add-gas")?.parameters).toEqual([
		{ name: "net", type: "Network" },
		{ name: "value", type: "float" },
		{ name: "value_2", type: "float" },
		{ name: "mw", type: "float", default: 10 },
	]);
});

test("adds a parameter under a name the workflow's own module does not take", () => {
	// Arrange
	const form = {
		...withParameters({ name: "net", type: "Network" }),
		name: "value",
	};

	// Act
	const added = addParameter(form, "add-gas");

	// Assert
	expect(findFunction(added, "add-gas")?.parameters).toEqual([
		{ name: "net", type: "Network" },
		{ name: "value_2", type: "float" },
	]);
});

test("moves a parameter given a default after the required ones", () => {
	// Arrange
	const form = withParameters(
		{ name: "net", type: "Network" },
		{ name: "mw", type: "float" },
		{ name: "share", type: "float" },
		{ name: "cap", type: "float", default: 5 },
	);

	// Act
	const given = setParameterDefault(form, "add-gas", "mw", 10);
	const cleared = setParameterDefault(given, "add-gas", "mw", undefined);

	// Assert
	expect(
		findFunction(given, "add-gas")?.parameters.map(({ name }) => name),
	).toEqual(["net", "share", "mw", "cap"]);
	expect(findFunction(given, "add-gas")?.parameters[2]).toEqual({
		name: "mw",
		type: "float",
		default: 10,
	});
	expect(
		findFunction(cleared, "add-gas")?.parameters.map(({ name }) => name),
	).toEqual(["net", "share", "mw", "cap"]);
	expect(findFunction(cleared, "add-gas")?.parameters[2]).toEqual({
		name: "mw",
		type: "float",
	});
});

test("calls only functions that do not call the one it is in", () => {
	// Arrange
	const f: WorkflowFunction = {
		name: "f",
		parameters: [],
		steps: [],
		result: null,
	};
	const g: WorkflowFunction = {
		name: "g",
		parameters: [],
		steps: [{ kind: "call", id: "g-calls-f", function: "f" }],
		result: null,
	};
	const h: WorkflowFunction = {
		name: "h",
		parameters: [],
		steps: [{ kind: "call", id: "h-calls-g", function: "g" }],
		result: null,
	};
	const form = { ...TOP_UP_GAS, functions: [ADD_GAS, f, g, h] };

	// Act
	const callable = listCallableFunctions(form, "f");

	// Assert
	expect(callable.map(({ name }) => name)).toEqual(["add-gas"]);
	expect(listCallableFunctions(form).map(({ name }) => name)).toEqual([
		"add-gas",
		"f",
		"g",
		"h",
	]);
});

test("adds a new function and its call that reads the step above", () => {
	// Arrange
	const form = withoutCalls(TOP_UP_GAS);

	// Act
	const added = insertedNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		SIGNATURES,
	);

	// Assert
	expect(added.name).toBe(suggestFunctionName(form));
	expect(added.name).toBe("function");
	expect(findFunction(added.form, added.name)).toEqual({
		name: "function",
		parameters: [{ name: "net", type: "Network" }],
		steps: [],
		result: { $param: "net" },
	});
	expect(added.form.steps[1]).toEqual({
		kind: "call",
		id: added.id,
		function: "function",
	});
});

test("adds a call with only its required arguments left out", () => {
	// Arrange
	const form = withParameters(
		{ name: "net", type: "Network" },
		{ name: "mw", type: "float" },
		{ name: "cap", type: "float", default: 5 },
	);

	// Act
	const inserted = insertCall(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		"add-gas",
		SIGNATURES,
	);

	// Assert
	if (!("form" in inserted)) throw new Error("the call was refused");
	expect(inserted.id).toBe("add-gas");
	expect(findNode(inserted.form, "add-gas")).toEqual({
		kind: "call",
		id: "add-gas",
		function: "add-gas",
	});
});

test("gives a call after a Solve the network the Solve holds", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const inserted = insertCall(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		"add-gas",
		SIGNATURES,
	);

	// Assert
	if (!("form" in inserted)) throw new Error("the call was refused");
	expect(findNode(inserted.form, inserted.id)).toEqual({
		kind: "call",
		id: inserted.id,
		function: "add-gas",
		input: { $output: "solve", attributes: ["network"] },
	});
});

test("never names a function's step recorded or output", () => {
	// Arrange
	const recorded: WorkflowFunction = {
		name: "recorded",
		parameters: [{ name: "net", type: "Network" }],
		steps: [],
		result: { $param: "net" },
	};
	const form = { ...TOP_UP_GAS, functions: [ADD_GAS, recorded] };

	// Act
	const inside = insertCall(
		form,
		WORKFLOW_STEPS,
		{ block: functionBlock("add-gas"), index: 1 },
		"recorded",
		SIGNATURES,
	);
	const outside = insertCall(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		"recorded",
		SIGNATURES,
	);

	// Assert
	expect("id" in inside && inside.id).toBe("recorded-2");
	expect("id" in outside && outside.id).toBe("recorded");
});

test("refuses a first call while a parameter holds the name a call imports", () => {
	// Arrange
	const form = withoutCalls(
		withParameters(
			{ name: "net", type: "Network" },
			{ name: "run_function", type: "float" },
		),
	);

	// Act
	const inserted = insertCall(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		"add-gas",
		SIGNATURES,
	);

	// Assert
	expect(inserted).toEqual({
		clash: {
			name: "run_function",
			holder: { kind: "parameter", name: "run_function", function: "add-gas" },
		},
	});
});

test("refuses to make a function while an input holds the name its call imports", () => {
	// Arrange
	const form: WorkflowForm = {
		...loadThenChange("raise-gas", { p_nom: { $var: "run_function" } }),
		variables: [{ name: "run_function", type: "float", default: 1 }],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	expect(made).toBeUndefined();
});

test("refuses a new function while an input holds the name its call imports", () => {
	// Arrange
	const form: WorkflowForm = {
		...withoutCalls(TOP_UP_GAS),
		variables: [{ name: "run_function", type: "float", default: 1 }],
	};

	// Act
	const added = insertNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		SIGNATURES,
	);

	// Assert
	expect(added).toEqual({
		clash: {
			name: "run_function",
			holder: { kind: "input", name: "run_function" },
		},
	});
});

test("makes a function of a step, its outside reads as parameters", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			node.kind === "loop_until"
				? {
						...node,
						body: node.body.map((inner) =>
							inner.kind === "step" && inner.id === "raise"
								? {
										...inner,
										keywords: {
											...inner.keywords,
											p_nom: { $add: { $var: "gas_price" } },
										},
									}
								: inner,
						),
					}
				: node,
		),
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "raise", new Map());

	// Assert
	expect(made?.name).toBe("raise-2");
	expect(made?.callId).toBe("raise");
	expect(made && findFunction(made.form, "raise-2")).toEqual({
		name: "raise-2",
		parameters: [
			{ name: "net", type: "Network" },
			{ name: "gas_price", type: "float" },
		],
		steps: [
			{
				kind: "step",
				id: "raise-2",
				step: "workflow.change",
				input: { $param: "net" },
				keywords: {
					component_type: "Generator",
					name: "gas",
					p_nom: { $add: { $param: "gas_price" } },
				},
			},
		],
		result: { $output: "raise-2" },
	});
	expect(made && findNode(made.form, "raise")).toEqual({
		kind: "call",
		id: "raise",
		function: "raise-2",
		input: { $loop_input: {} },
		arguments: { gas_price: { $var: "gas_price" } },
	});
});

test("gives a made function's step an id whose generated names no parameter holds", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		functions: [
			{
				name: "other",
				parameters: [{ name: "raise_2_output", type: "float" }],
				steps: [],
				result: { $param: "raise_2_output" },
			},
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "raise", new Map());

	// Assert
	expect(made && findFunction(made.form, made.name)?.steps[0]).toMatchObject({
		id: "raise-3",
	});
});

test("inlines a use with its arguments put in and fresh ids", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps,
			{
				kind: "step",
				id: "save",
				step: "workflow.save",
				input: { $output: "head-start" },
				keywords: { as_new_version_of: { $var: "base" } },
			},
		],
	};

	// Act
	const inlinedRemoval = inlineCall(form, WORKFLOW_STEPS, "head-start");
	const loopedRemoval = inlineCall(form, WORKFLOW_STEPS, "top-up");
	if ("blockedBy" in inlinedRemoval || "blockedBy" in loopedRemoval)
		throw new Error("the inline was refused");
	const inlined = inlinedRemoval.form;
	const looped = loopedRemoval.form;

	// Assert
	expect(inlined.steps.map((node) => "id" in node && node.id)).toEqual([
		"load",
		"add-gas-change-2",
		"top-up-loop",
		"save",
	]);
	expect(inlined.steps[1]).toEqual({
		kind: "step",
		id: "add-gas-change-2",
		step: "workflow.change",
		keywords: {
			component_type: "Generator",
			name: "gas",
			p_nom: { $add: 10 },
		},
	});
	expect(findNode(inlined, "save")).toHaveProperty("input", {
		$output: "add-gas-change-2",
	});
	expect(inlined.functions).toEqual([ADD_GAS]);
	expect(findNode(looped, "add-gas-change-2")).toEqual({
		kind: "step",
		id: "add-gas-change-2",
		step: "workflow.change",
		input: { $loop_input: {} },
		keywords: {
			component_type: "Generator",
			name: "gas",
			p_nom: { $add: 20 },
		},
	});
	expect(findNode(looped, "top-up")).toBeUndefined();
});

// Load, then Solve, then a use of `pass` given the solved network, then a Change.
const passAfterSolve = (
	fn: WorkflowFunction,
	then: WorkflowNode,
): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [ADD_GAS, fn],
	steps: [
		...TOP_UP_GAS.steps.slice(0, 1),
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "call",
			id: "pass",
			function: fn.name,
			input: { $output: "solve", attributes: ["network"] },
		},
		then,
	],
});

const PASS: WorkflowFunction = {
	name: "pass",
	parameters: [{ name: "net", type: "Network" }],
	steps: [],
	result: { $param: "net" },
};

const CHANGE: WorkflowNode = {
	kind: "step",
	id: "change",
	step: "workflow.change",
	keywords: { component_type: "Generator", name: "gas", p_nom: 5 },
};

test("leaves a literal record that shares a step's id as it was when inlining a use", () => {
	// Arrange
	const record = { kind: "asset", id: "add-gas-change" };
	const [held] = ADD_GAS.steps;
	if (held?.kind !== "step") throw new Error("add-gas starts with a step");
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			{
				...ADD_GAS,
				steps: [{ ...held, keywords: { ...held.keywords, target: record } }],
			},
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "head-start");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "add-gas-change-2")).toHaveProperty(
		"keywords.target",
		record,
	);
});

test("gives the node after an inlined use, read by position, what the use gave", () => {
	// Arrange
	const form = passAfterSolve(PASS, CHANGE);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "pass");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "change")).toHaveProperty("input", {
		$output: "solve",
		attributes: ["network"],
	});
});

test("gives the node after an inlined use the step its result names, not its last", () => {
	// Arrange
	const twoChanges: WorkflowFunction = {
		...PASS,
		steps: [
			{ ...CHANGE, id: "first" },
			{ ...CHANGE, id: "second", input: { $param: "net" } },
		],
		result: { $output: "first" },
	};
	const form = passAfterSolve(twoChanges, CHANGE);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "pass");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "change")).toHaveProperty("input", {
		$output: "first-2",
	});
});

test("refuses to inline a use a loop after it reads by position", () => {
	// Arrange
	const form = passAfterSolve(PASS, {
		kind: "loop_until",
		id: "again",
		max_passes: 2,
		on_limit: "stop",
		body: [],
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "pass");

	// Assert
	expect(inlined).toEqual({ blockedBy: "again", reason: "reader" });
});

test("makes no function of a Load, whose network input no parameter takes", () => {
	// Act
	const made = makeFunction(RAISE_GAS, WORKFLOW_STEPS, "load", new Map());

	// Assert
	expect(made).toBeUndefined();
});

test("names a function made of a Solve apart from the solve step it imports", () => {
	// Act
	const made = makeFunction(RAISE_GAS, WORKFLOW_STEPS, "solve", new Map());

	// Assert
	expect(made?.name).toBe("solve-2");
	expect(findNode(made?.form ?? RAISE_GAS, "solve")).toMatchObject({
		kind: "call",
		function: "solve-2",
	});
});

test("keeps a default through a retype only where the new type can hold it", () => {
	// Arrange
	const form = withParameters(
		{ name: "net", type: "Network" },
		{ name: "mw", type: "float", default: 10 },
	);
	const retype = (type: string) =>
		findFunction(setParameterType(form, "add-gas", "mw", type), "add-gas")
			?.parameters[1];

	// Act
	const shown = ["int", "bool", "str"].map(retype);

	// Assert
	expect(shown).toEqual([
		{ name: "mw", type: "int", default: 10 },
		{ name: "mw", type: "bool" },
		{ name: "mw", type: "str" },
	]);
});

test("gives a new function after a Solve the network the Solve holds", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const added = insertedNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		SIGNATURES,
	);

	// Assert
	expect(findFunction(added.form, added.name)?.parameters).toEqual([
		{ name: "net", type: "Network" },
	]);
	expect(findNode(added.form, added.id)).toHaveProperty("input", {
		$output: "solve",
		attributes: ["network"],
	});
});

test("gives a new function after a call the network the call gives", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: TOP_UP_GAS.steps.slice(0, 2),
	};

	// Act
	const added = insertedNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		SIGNATURES,
	);

	// Assert
	expect(findFunction(added.form, added.name)?.parameters).toEqual([
		{ name: "net", type: "Network" },
	]);
	expect(findNode(added.form, added.id)).not.toHaveProperty("input");
});

test("keeps the step below a new function that takes nothing reading what it read", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [...TOP_UP_GAS.steps.slice(0, 2), CHANGE],
	};

	// Act
	const added = insertNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		new Map(),
	);

	// Assert
	if ("blockedBy" in added || "clash" in added)
		throw new Error("the new function was refused");
	expect(findFunction(added.form, added.name)?.parameters).toEqual([]);
	expect(findNode(added.form, "change")).toHaveProperty("input", {
		$output: "head-start",
	});
});

const SOLVING: WorkflowFunction = {
	name: "solving",
	parameters: [{ name: "net", type: "Network" }],
	steps: [{ kind: "step", id: "solving-solve", step: "workflow.solve" }],
	result: { $output: "solving-solve" },
};

test("keeps a loop's test after the copy of the use it reads", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [ADD_GAS, SOLVING],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{
						kind: "call",
						id: "attempt",
						function: "solving",
						input: { $loop_input: {} },
					},
					{
						kind: "finished_when",
						condition: { $output: "attempt", attributes: ["is_feasible"] },
						value: { $output: "attempt", attributes: ["network"] },
					},
					{ ...CHANGE, input: { $loop_input: {} } },
				],
			},
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "attempt");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	const loop = findNode(inlined.form, "again");
	expect(loop?.kind === "loop_until" && loop.body).toEqual([
		{ kind: "step", id: "solving-solve-2", step: "workflow.solve" },
		{
			kind: "finished_when",
			condition: { $output: "solving-solve-2", attributes: ["is_feasible"] },
			value: { $output: "solving-solve-2", attributes: ["network"] },
		},
		{ ...CHANGE, input: { $loop_input: {} } },
	]);
});

test("refuses to inline a use whose copy's loop test would take a name an input holds", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		variables: [
			...TOP_UP_GAS.variables,
			{ name: "previous_solving_solve_2_objective", type: "float" },
		],
		functions: [ADD_GAS, SOLVING],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{
						kind: "call",
						id: "attempt",
						function: "solving",
						input: { $loop_input: {} },
					},
					{
						kind: "finished_when",
						condition: {
							$compare: {
								left: { $output: "attempt", attributes: ["objective"] },
								operator: "<",
								right: {
									$previous: { $output: "attempt", attributes: ["objective"] },
								},
							},
						},
						value: { $output: "attempt", attributes: ["network"] },
					},
				],
			},
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "attempt");

	// Assert
	expect(inlined).toEqual({ blockedBy: "attempt", reason: "name" });
});

// Two loaded networks, then a use of `fn` given the first, which is not the one above it.
const usedOnFirst = (fn: WorkflowFunction): WorkflowForm => ({
	...TOP_UP_GAS,
	variables: [
		{ name: "a", type: "NetworkRef", framework: "pypsa" },
		{ name: "b", type: "NetworkRef", framework: "pypsa" },
	],
	functions: [ADD_GAS, fn],
	steps: [
		{ kind: "step", id: "load-a", step: "workflow.load", input: { $var: "a" } },
		{ kind: "step", id: "load-b", step: "workflow.load", input: { $var: "b" } },
		{
			kind: "call",
			id: "use",
			function: fn.name,
			input: { $output: "load-a" },
		},
	],
});

test("gives a copied first call the network the inlined use was given", () => {
	// Arrange
	const form = usedOnFirst({
		...OUTER,
		steps: [{ kind: "call", id: "outer-add", function: "add-gas" }],
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "outer-add-2")).toEqual({
		kind: "call",
		id: "outer-add-2",
		function: "add-gas",
		input: { $output: "load-a" },
	});
});

test("gives a copied first step the network the inlined use was given by name", () => {
	// Arrange
	const form = usedOnFirst({ ...ADD_GAS, name: "other-gas" });
	const named: WorkflowForm = {
		...form,
		steps: form.steps.map((node) =>
			node.kind === "call"
				? {
						kind: "call",
						id: node.id,
						function: node.function,
						arguments: { net: { $output: "load-a" }, mw: 5 },
					}
				: node,
		),
	};

	// Act
	const inlined = inlineCall(named, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "add-gas-change-2")).toHaveProperty("input", {
		$output: "load-a",
	});
});

test("gives a copied first call that names its network no input beside it", () => {
	// Arrange
	const form = usedOnFirst({
		...OUTER,
		steps: [
			{
				kind: "call",
				id: "outer-add",
				function: "add-gas",
				arguments: { net: { $param: "net" }, mw: 5 },
			},
		],
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "outer-add-2")).toEqual({
		kind: "call",
		id: "outer-add-2",
		function: "add-gas",
		arguments: { net: { $output: "load-a" }, mw: 5 },
	});
});

// A use of add-gas that gives its network by name, as a function's call may.
const NAMED_USE: WorkflowForm = {
	...TOP_UP_GAS,
	steps: TOP_UP_GAS.steps.map((node) =>
		node.kind === "call" && node.id === "head-start"
			? {
					...node,
					arguments: { net: { $output: "load" }, mw: 10 },
				}
			: node,
	),
};

test("reads the network a call gives by name", () => {
	// Arrange
	const call = findNode(NAMED_USE, "head-start");
	if (call?.kind !== "call") throw new Error("the call is missing");

	// Act
	const read = readCallInput(NAMED_USE, call);

	// Assert
	expect(read).toEqual({ $output: "load" });
});

test("changes the network a call gives by name where it stands", () => {
	// Act
	const changed = setCallInput(NAMED_USE, "head-start", {
		$output: "load-b",
	});

	// Assert
	expect(findNode(changed, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		arguments: { net: { $output: "load-b" }, mw: 10 },
	});
});

test("clears the network a call gives by name", () => {
	// Act
	const cleared = setCallInput(NAMED_USE, "head-start", undefined);

	// Assert
	expect(findNode(cleared, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		arguments: { mw: 10 },
	});
});

// `ten` gives the float it is given, so a use of it with `mw: 20` gives the plain 20.
const TEN: WorkflowFunction = {
	name: "ten",
	parameters: [{ name: "mw", type: "float", default: 10 }],
	steps: [],
	result: { $param: "mw" },
};

const usedForAFloat = (reader: WorkflowNode | undefined): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [TEN],
	steps: [
		...TOP_UP_GAS.steps.slice(0, 1),
		{ kind: "call", id: "c", function: "ten", arguments: { mw: 20 } },
		...(reader === undefined ? [] : [reader]),
	],
});

// `choose` tests its `flag` parameter in an If, which takes only a reference.
const CHOOSE: WorkflowFunction = {
	name: "choose",
	parameters: [
		{ name: "net", type: "Network" },
		{ name: "flag", type: "bool" },
	],
	steps: [conditionNode("pick", { $param: "flag" }, [])],
	result: { $param: "net" },
};

const usedToChoose = (flag: WorkflowValue): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [CHOOSE],
	steps: [
		...TOP_UP_GAS.steps.slice(0, 1),
		{ kind: "call", id: "use", function: "choose", arguments: { flag } },
	],
});

test("refuses to inline a use giving a plain value to a test inside its function", () => {
	// Act
	const inlined = inlineCall(usedToChoose(true), WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "pick", reason: "value" });
});

test("inlines a use giving a reference to a test inside its function", () => {
	// Act
	const inlined = inlineCall(
		usedToChoose({ $output: "load", attributes: ["flag"] }),
		WORKFLOW_STEPS,
		"use",
	);

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "pick-2")).toHaveProperty("condition", {
		$output: "load",
		attributes: ["flag"],
	});
});

test("refuses to inline a use whose function gives a plain value to the result of a function", () => {
	// Arrange
	const form: WorkflowForm = {
		...usedForAFloat(undefined),
		functions: [
			TEN,
			{
				name: "g",
				parameters: [],
				steps: [
					{ kind: "call", id: "gc", function: "ten", arguments: { mw: 20 } },
				],
				result: { $output: "gc" },
			},
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "gc");

	// Assert
	expect(inlined).toEqual({ blockedBy: "g", reason: "value" });
});

test("refuses to inline a use giving a variable to a function result that takes a field of it", () => {
	// Arrange
	const form: WorkflowForm = {
		...usedForAFloat(undefined),
		functions: [
			TEN,
			{
				name: "g",
				parameters: [],
				steps: [
					{
						kind: "call",
						id: "gc",
						function: "ten",
						arguments: { mw: { $var: "base" } },
					},
				],
				result: { $output: "gc", attributes: ["p_nom"] },
			},
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "gc");

	// Assert
	expect(inlined).toEqual({ blockedBy: "g", reason: "value" });
});

test("refuses to inline a use giving a plain value to the input of a step", () => {
	// Arrange
	const form = usedForAFloat({
		...CHANGE,
		id: "after",
		input: { $output: "c" },
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "c");

	// Assert
	expect(inlined).toEqual({ blockedBy: "after", reason: "value" });
});

test("refuses to inline a use giving a plain value to the start of a for each", () => {
	// Arrange
	const form = usedForAFloat({
		kind: "for_each",
		id: "each",
		start: { $output: "c" },
		items: [1, 2],
		body: [],
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "c");

	// Assert
	expect(inlined).toEqual({ blockedBy: "each", reason: "value" });
});

test.each([
	["a plain value", 20],
	["a variable", { $var: "base" }],
])(
	"refuses to inline a use giving %s to a read that takes an attribute of it",
	(_, given) => {
		// Arrange
		const form = usedForAFloat({
			kind: "step",
			id: "after",
			step: "workflow.change",
			input: { $output: "load" },
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: { $output: "c", attributes: ["p_nom"] },
			},
		});
		const [load, call, after] = form.steps;
		if (call?.kind !== "call" || load === undefined || after === undefined)
			throw new Error("the form lacks its steps");

		// Act
		const inlined = inlineCall(
			{ ...form, steps: [load, { ...call, arguments: { mw: given } }, after] },
			WORKFLOW_STEPS,
			"c",
		);

		// Assert
		expect(inlined).toEqual({ blockedBy: "after", reason: "value" });
	},
);

test("inlines a use giving a plain value to a keyword of a step", () => {
	// Arrange
	const form = usedForAFloat({
		kind: "step",
		id: "after",
		step: "workflow.change",
		input: { $output: "load" },
		keywords: {
			component_type: "Generator",
			name: "gas",
			p_nom: { $output: "c" },
		},
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "c");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "after")).toHaveProperty("keywords.p_nom", 20);
});

test("inlines a use giving a plain value to the right of a test of an If", () => {
	// Arrange
	const form = usedForAFloat(
		conditionNode(
			"check",
			{
				$compare: {
					left: { $output: "load", attributes: ["p_nom"] },
					operator: "<",
					right: { $output: "c" },
				},
			},
			[{ ...CHANGE, id: "then", input: { $output: "load" } }],
			[{ ...CHANGE, id: "otherwise", input: { $output: "load" } }],
		),
	);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "c");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "check")).toHaveProperty(
		"condition.$compare.right",
		20,
	);
});

// `bounded` reads its `limit` where a loop takes a plain value as well as a reference
// (`max_passes`, the right of a comparison) and where only a reference can stand.
const boundedFunction = ({
	maxPasses = { $param: "limit" },
	left = { $pass_number: {} },
	right = { $param: "limit" },
}: {
	maxPasses?: WorkflowValue;
	left?: WorkflowValue;
	right?: WorkflowValue;
}): WorkflowFunction => ({
	name: "bounded",
	parameters: [
		{ name: "net", type: "Network" },
		{ name: "limit", type: "int", default: 10 },
	],
	steps: [
		{
			kind: "loop_until",
			id: "bounded-loop",
			max_passes: maxPasses,
			on_limit: "stop",
			body: [
				{
					kind: "finished_when",
					condition: { $compare: { left, operator: ">=", right } },
					value: { $loop_input: {} },
				},
			],
		},
	],
	result: { $output: "bounded-loop" },
});

const usedBounded = (
	fn: WorkflowFunction,
	limit: WorkflowValue,
): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [fn],
	steps: [
		...TOP_UP_GAS.steps.slice(0, 1),
		{ kind: "call", id: "use", function: "bounded", arguments: { limit } },
	],
});

test("inlines a use giving a plain value to the pass limit of a loop", () => {
	// Arrange
	const form = usedBounded(boundedFunction({ right: 3 }), 100);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(inlined.form.steps[1]).toHaveProperty("max_passes", 100);
});

test("inlines a use giving a plain value to the right of a comparison", () => {
	// Arrange
	const form = usedBounded(boundedFunction({ maxPasses: 5 }), 100);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(inlined.form.steps[1]).toHaveProperty(
		"body.0.condition.$compare.right",
		100,
	);
});

test("refuses to inline a use giving a plain value to the left of a comparison", () => {
	// Arrange
	const form = usedBounded(
		boundedFunction({ maxPasses: 5, left: { $param: "limit" }, right: 3 }),
		100,
	);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "bounded-loop", reason: "value" });
});

test("refuses to inline a use giving a plain value to a member of an All", () => {
	// Arrange
	const form = usedBounded(boundedFunction({ maxPasses: 5 }), true);
	const [fn] = form.functions ?? [];
	const loop = fn?.steps[0];
	if (fn === undefined || loop?.kind !== "loop_until")
		throw new Error("the function is missing its loop");
	const flagged: WorkflowForm = {
		...form,
		functions: [
			{
				...fn,
				steps: [
					{
						...loop,
						body: [
							{
								kind: "finished_when",
								condition: { $all: [{ $param: "limit" }] },
								value: { $loop_input: {} },
							},
						],
					},
				],
			},
		],
	};

	// Act
	const inlined = inlineCall(flagged, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "bounded-loop", reason: "value" });
});

test("refuses to inline a use that leaves out a parameter its function tests in an If", () => {
	// Arrange
	const form: WorkflowForm = {
		...usedToChoose(true),
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{ kind: "call", id: "use", function: "choose" },
		],
	};

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "use", reason: "unbound" });
});

test("refuses to inline a use given by name a network its function's first loop cannot start from", () => {
	// Arrange
	const form = usedOnFirst({
		...OUTER,
		steps: [
			{
				kind: "loop_until",
				id: "outer-loop",
				max_passes: 2,
				on_limit: "stop",
				body: [],
			},
		],
		result: { $output: "outer-loop" },
	});
	const named: WorkflowForm = {
		...form,
		steps: form.steps.map((node) =>
			node.kind === "call"
				? {
						kind: "call",
						id: node.id,
						function: node.function,
						arguments: { net: { $output: "load-a" } },
					}
				: node,
		),
	};

	// Act
	const inlined = inlineCall(named, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "use", reason: "entry" });
});

test("refuses to inline a use given a network its function's first loop cannot start from", () => {
	// Arrange
	const form = usedOnFirst({
		...OUTER,
		steps: [
			{
				kind: "loop_until",
				id: "outer-loop",
				max_passes: 2,
				on_limit: "stop",
				body: [],
			},
		],
		result: { $output: "outer-loop" },
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "use", reason: "entry" });
});

test("renames a step called output inside the frame it makes a function of", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [ADD_GAS],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			conditionNode("check", true, [
				{ ...CHANGE, id: "output" },
				{ ...CHANGE, id: "after", input: { $output: "output" } },
			]),
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "check", SIGNATURES);

	// Assert
	const body =
		made === undefined ? undefined : findFunction(made.form, made.name);
	const [frame] = body?.steps ?? [];
	expect(frame?.kind === "condition" && frame.then).toEqual([
		{ ...CHANGE, id: "output-2" },
		{ ...CHANGE, id: "after", input: { $output: "output-2" } },
	]);
});

test("renames a step called output past the name its frame's function takes", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [ADD_GAS],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			conditionNode("output-2-output", true, [{ ...CHANGE, id: "output" }]),
		],
	};

	// Act
	const made = makeFunction(
		form,
		WORKFLOW_STEPS,
		"output-2-output",
		SIGNATURES,
	);

	// Assert
	const body =
		made === undefined ? undefined : findFunction(made.form, made.name);
	const [frame] = body?.steps ?? [];
	expect(frame?.kind === "condition" && frame.then).toEqual([
		{ ...CHANGE, id: "output-3" },
	]);
});

const GIVES_FIRST: WorkflowFunction = {
	name: "gives-first",
	parameters: [{ name: "net", type: "Network" }],
	steps: [
		{ ...CHANGE, id: "first" },
		{ ...CHANGE, id: "second", input: { $param: "net" } },
	],
	result: { $output: "first" },
};

const afterLoad = (fn: WorkflowFunction, then: WorkflowNode): WorkflowForm => ({
	...TOP_UP_GAS,
	functions: [ADD_GAS, fn],
	steps: [...TOP_UP_GAS.steps.slice(0, 1), then],
});

test("refuses to inline a use last in a branch or a loop's body whose function gives another step than its last", () => {
	// Arrange
	const use: WorkflowNode = {
		kind: "call",
		id: "use",
		function: "gives-first",
	};
	const inBranch = afterLoad(GIVES_FIRST, conditionNode("branch", true, [use]));
	const inLoop = afterLoad(GIVES_FIRST, {
		kind: "loop_until",
		id: "again",
		max_passes: 2,
		on_limit: "stop",
		body: [{ ...use, input: { $loop_input: {} } }],
	});

	// Act
	const branched = inlineCall(inBranch, WORKFLOW_STEPS, "use");
	const looped = inlineCall(inLoop, WORKFLOW_STEPS, "use");

	// Assert
	expect(branched).toEqual({ blockedBy: "branch", reason: "last" });
	expect(looped).toEqual({ blockedBy: "again", reason: "last" });
});

test("refuses to inline a use whose function reads a parameter in a loop's body, given a value from outside it", () => {
	// Arrange
	const eachReadsNet: WorkflowFunction = {
		name: "each-reads-net",
		parameters: [{ name: "net", type: "Network" }],
		steps: [
			{
				kind: "for_each",
				id: "each",
				items: [1, 2],
				body: [{ ...CHANGE, id: "inner", input: { $param: "net" } }],
			},
		],
		result: { $output: "each" },
	};
	const form = afterLoad(eachReadsNet, {
		kind: "call",
		id: "use",
		function: "each-reads-net",
	});

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "each", reason: "loop" });
});

test("keeps the explicit input of a copied first step the catalog does not list", () => {
	// Arrange
	const form = usedOnFirst({
		...OUTER,
		parameters: [
			{ name: "net", type: "Network" },
			{ name: "other", type: "Network" },
		],
		steps: [
			{ kind: "step", id: "odd", step: "lab.odd", input: { $param: "other" } },
		],
		result: { $output: "odd" },
	});
	const given: WorkflowForm = {
		...form,
		steps: form.steps.map((node) =>
			node.kind === "call"
				? { ...node, arguments: { other: { $output: "load-b" } } }
				: node,
		),
	};

	// Act
	const inlined = inlineCall(given, WORKFLOW_STEPS, "use");

	// Assert
	if ("blockedBy" in inlined) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "odd-2")).toHaveProperty("input", {
		$output: "load-b",
	});
});

test("makes no function of a step a loop's test reads through previous", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			node.kind === "loop_until"
				? {
						...node,
						body: node.body.map((inner) =>
							inner.kind === "finished_when"
								? {
										...inner,
										condition: {
											$compare: {
												left: { $output: "solve", attributes: ["objective"] },
												operator: "<",
												right: {
													$previous: {
														$output: "solve",
														attributes: ["objective"],
													},
												},
											},
										},
									}
								: inner,
						),
					}
				: node,
		),
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "solve", new Map());

	// Assert
	expect(made).toBeUndefined();
});

test("makes no function of a step that reads by position what is not a network", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "solve", step: "workflow.solve" },
			CHANGE,
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	expect(made).toBeUndefined();
});

test("makes no function of a step the catalog does not list", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "odd", step: "lab.odd" },
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "odd", new Map());

	// Assert
	expect(made).toBeUndefined();
});

const loadThenChange = (name: string, keywords: Record<string, unknown>) =>
	({
		...RAISE_GAS,
		name,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{
				kind: "step",
				id: "change",
				step: "workflow.change",
				keywords: { component_type: "Generator", name: "gas", ...keywords },
			},
		],
	}) as WorkflowForm;

test("leaves a literal record that shares a step's id as it was when making a function", () => {
	// Arrange
	const record = { kind: "asset", id: "change" };
	const form = loadThenChange("raise-gas", { p_nom: 5, target: record });

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	const [inner] = body?.steps ?? [];
	expect(inner?.kind === "step" && inner.id).not.toBe("change");
	expect(inner?.kind === "step" && inner.keywords?.target).toEqual(record);
});

test("gives the network a made function takes a name the generated module leaves free", () => {
	// Arrange
	const form = loadThenChange("net", { p_nom: 5 });

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	expect(body?.parameters).toEqual([{ name: "net_2", type: "Network" }]);
});

// A change that reads an attribute of the solve above it, given its network by name.
const changeReadingSolve = (attribute: string): WorkflowForm => ({
	...RAISE_GAS,
	steps: [
		...RAISE_GAS.steps.slice(0, 1),
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "step",
			id: "change",
			step: "workflow.change",
			input: { $output: "load" },
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: { $output: "solve", attributes: [attribute] },
			},
		},
	],
});

test("makes no function of a step reading a value that may be null, which no parameter holds", () => {
	// Act
	const made = makeFunction(
		changeReadingSolve("objective"),
		WORKFLOW_STEPS,
		"change",
		new Map(),
	);

	// Assert
	expect(made).toBeUndefined();
});

test("takes a value that is never null as a parameter", () => {
	// Act
	const made = makeFunction(
		changeReadingSolve("is_feasible"),
		WORKFLOW_STEPS,
		"change",
		new Map(),
	);

	// Assert
	const body = made && findFunction(made.form, made.name);
	expect(body?.parameters).toContainEqual({
		name: "solve_is_feasible",
		type: "bool",
	});
});

test("names a made function apart from a step's generated output", () => {
	// Arrange
	const form: WorkflowForm = {
		...loadThenChange("raise-gas", { p_nom: 5 }),
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{
				kind: "step",
				id: "load-output",
				step: "workflow.change",
				keywords: { component_type: "Generator", name: "gas", p_nom: 5 },
			},
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "load-output", new Map());

	// Assert
	expect(made?.name).toBe("load-output-2");
});

test("gives a value a made function takes a name the generated module leaves free", () => {
	// Arrange
	const form = loadThenChange("gas-price", { p_nom: { $var: "gas_price" } });

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	expect(body?.parameters.map((parameter) => parameter.name)).toEqual([
		"net",
		"gas_price_2",
	]);
	expect(made && findNode(made.form, "change")).toHaveProperty("arguments", {
		gas_price_2: { $var: "gas_price" },
	});
});

test("makes no function of an If whose first step in a branch is one the catalog does not list, after what is not a network", () => {
	// Arrange
	const odd: WorkflowNode = { kind: "step", id: "odd", step: "lab.odd" };
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "solve", step: "workflow.solve" },
			conditionNode("check", true, [odd], [{ ...odd, id: "other" }]),
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "check", new Map());

	// Assert
	expect(made).toBeUndefined();
});

test("gives the network of a new function a name the generated module leaves free", () => {
	// Arrange
	const form: WorkflowForm = { ...withoutCalls(TOP_UP_GAS), name: "net" };

	// Act
	const added = insertedNewFunction(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		SIGNATURES,
	);

	// Assert
	expect(findFunction(added.form, added.name)).toMatchObject({
		parameters: [{ name: "net_2", type: "Network" }],
		result: { $param: "net_2" },
	});
});

test("gives the network of an added function a name the generated module leaves free", () => {
	// Arrange
	const form: WorkflowForm = { ...withoutCalls(TOP_UP_GAS), name: "net" };

	// Act
	const added = addFunction(form, WORKFLOW_STEPS);

	// Assert
	expect(findFunction(added.form, added.name)).toMatchObject({
		parameters: [{ name: "net_2", type: "Network" }],
		result: { $param: "net_2" },
	});
});

test("gives a value a made function takes a name apart from the function's own", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "go", step: "workflow.solve" },
			{
				kind: "step",
				id: "go-network",
				step: "workflow.change",
				input: { $output: "load" },
				keywords: {
					component_type: "Generator",
					name: "gas",
					p_nom: { $output: "go", attributes: ["network"] },
				},
			},
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "go-network", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	expect(made?.name).toBe("go-network");
	expect(body?.parameters.map((parameter) => parameter.name)).toContain(
		"go_network_2",
	);
});

test("gives a value a made function takes a name apart from a loop test's read of the pass before", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "previous", step: "workflow.solve" },
			{
				kind: "step",
				id: "change",
				step: "workflow.change",
				input: { $output: "load" },
				keywords: {
					component_type: "Generator",
					name: "gas",
					p_nom: { $output: "previous", attributes: ["is_feasible"] },
				},
			},
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{ kind: "step", id: "is-feasible", step: "workflow.solve" },
					{
						kind: "finished_when",
						condition: { $previous: { $output: "is-feasible" } },
						value: { $output: "is-feasible", attributes: ["network"] },
					},
				],
			},
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	expect(body?.parameters.map((parameter) => parameter.name)).toContain(
		"previous_is_feasible_2",
	);
});

test("gives a value a made function takes a name apart from a renamed loop test's read of the pass before", () => {
	// Arrange
	const readsSolve = (id: string): WorkflowNode => ({
		kind: "step",
		id,
		step: "workflow.change",
		input: { $output: "load" },
		keywords: {
			component_type: "Generator",
			name: "gas",
			p_nom: { $output: "previous-recorded-2", attributes: ["is_feasible"] },
		},
	});
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{ kind: "step", id: "previous-recorded-2", step: "workflow.solve" },
			conditionNode(
				"check",
				true,
				[
					readsSolve("then-change"),
					{
						kind: "loop_until",
						id: "again",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{ kind: "step", id: "recorded", step: "workflow.solve" },
							{
								kind: "finished_when",
								condition: {
									$previous: {
										$output: "recorded",
										attributes: ["is_feasible"],
									},
								},
								value: { $output: "recorded", attributes: ["network"] },
							},
						],
					},
				],
				[readsSolve("else-change")],
			),
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "check", new Map());

	// Assert
	const body = made && findFunction(made.form, made.name);
	const names = body?.parameters.map((parameter) => parameter.name) ?? [];
	expect(names).toContain("previous_recorded_2_is_feasible_2");
});

test("makes no function of a step that reads a value of a type no check has given", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 2),
			{
				kind: "step",
				id: "change",
				step: "workflow.change",
				input: { $output: "load" },
				keywords: {
					component_type: "Generator",
					name: "gas",
					p_nom: { $output: "head-start", attributes: ["mw"] },
				},
			},
		],
	};

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "change", new Map());

	// Assert
	expect(made).toBeUndefined();
});

// `other` holds a parameter named for a name the generated module would claim.
const withParameterNamed = (
	form: WorkflowForm,
	name: string,
): WorkflowForm => ({
	...form,
	functions: [
		...(form.functions ?? []),
		{
			name: "other",
			parameters: [{ name, type: "float" }],
			steps: [],
			result: { $param: name },
		},
	],
});

test("gives an inlined use's copy an id whose generated name no function's parameter holds", () => {
	// Arrange
	const form = withParameterNamed(TOP_UP_GAS, "add_gas_change_2_output");

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "head-start");

	// Assert
	if (!("form" in inlined)) throw new Error("the inline was refused");
	expect(findNode(inlined.form, "add-gas-change-2")).toBeUndefined();
	expect(findNode(inlined.form, "add-gas-change-3")).toBeDefined();
});

test("names a made function apart from the name a function's parameter holds", () => {
	// Arrange
	const form = withParameterNamed(
		{
			...RAISE_GAS,
			steps: [
				...RAISE_GAS.steps.slice(0, 1),
				{
					kind: "step",
					id: "rate",
					step: "workflow.change",
					keywords: { component_type: "Generator", name: "gas", p_nom: 5 },
				},
			],
		},
		"rate",
	);

	// Act
	const made = makeFunction(form, WORKFLOW_STEPS, "rate", new Map());

	// Assert
	expect(made?.name).toBe("rate-2");
});

test("refuses to remove a parameter only a loop's stop test reads", () => {
	// Arrange
	const form = usedBounded(boundedFunction({ maxPasses: 5 }), 100);

	// Act
	const removal = removeParameter(form, "bounded", "limit");

	// Assert
	expect(removal).toEqual({ blockedBy: "bounded-loop", by: "node" });
});

test("refuses to remove a parameter only the value of a loop's stop test reads", () => {
	// Arrange
	const function_ = boundedFunction({ maxPasses: 5, right: 3 });
	const form = usedBounded(
		{
			...function_,
			steps: function_.steps.map((node) =>
				node.kind === "loop_until"
					? {
							...node,
							body: node.body.map((inner) =>
								inner.kind === "finished_when"
									? { ...inner, value: { $param: "limit" } }
									: inner,
							),
						}
					: node,
			),
		},
		100,
	);

	// Act
	const removal = removeParameter(form, "bounded", "limit");

	// Assert
	expect(removal).toEqual({ blockedBy: "bounded-loop", by: "node" });
});

test("clears the network a call gives by name when the first parameter stops being a Network", () => {
	// Act
	const retyped = setParameterType(NAMED_USE, "add-gas", "net", "float");

	// Assert
	expect(findNode(retyped, "head-start")).toEqual({
		kind: "call",
		id: "head-start",
		function: "add-gas",
		arguments: { mw: 10 },
	});
});

test("refuses to inline a use giving a plain value to the right of a comparison whose left is no read", () => {
	// Arrange
	const form = usedBounded(
		boundedFunction({ maxPasses: 5, left: 3, right: { $param: "limit" } }),
		100,
	);

	// Act
	const inlined = inlineCall(form, WORKFLOW_STEPS, "use");

	// Assert
	expect(inlined).toEqual({ blockedBy: "bounded-loop", reason: "value" });
});
