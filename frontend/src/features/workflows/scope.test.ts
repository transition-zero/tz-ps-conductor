import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { describe, expect, test } from "vitest";

import {
	functionBlock,
	moveToGap,
	ROOT,
	removeNode,
} from "@/features/workflows/form";

import {
	buildSignatures,
	describeSignature,
	findFlowingAt,
	findScope,
	findStopTestBreak,
	findTestScope,
	isFitting,
	isLoopKept,
	isReadable,
	listReferenceOffers,
	type Scope,
	UNKNOWN_TYPE,
} from "@/features/workflows/scope";
import { formatReference } from "@/features/workflows/values";
import {
	ADD_GAS,
	conditionNode,
	EXTRA_STEPS,
	RAISE_GAS,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const STEPS = [...WORKFLOW_STEPS, ...EXTRA_STEPS];

const step = (id: string, name = "workflow.change"): WorkflowNode => ({
	kind: "step",
	id,
	step: name,
});

const formOf = (steps: WorkflowNode[]): WorkflowForm => ({
	name: "test",
	variables: RAISE_GAS.variables,
	steps,
});

const scopeAt = (form: WorkflowForm, id: string): Scope => {
	const scope = findScope(form, STEPS, id);
	if (scope === undefined) throw new Error(`No ${id}`);
	return scope;
};

const ids = (scope: Scope) => scope.outputs.map((output) => output.id);

const offered = (
	scope: Scope,
	wants?: Parameters<typeof listReferenceOffers>[2],
) => {
	const { fitting, other } = listReferenceOffers(
		scope,
		RAISE_GAS.variables,
		wants,
	);
	const names = (offers: typeof fitting) =>
		offers.map(({ reference }) => formatReference(reference));
	return { fitting: names(fitting), other: names(other) };
};

const NETWORK = { kind: "network", is_nullable: false } as const;

describe("findScope", () => {
	test("offers a step in a loop body only its own earlier steps and its loop", () => {
		// Act
		const scope = scopeAt(RAISE_GAS, "raise");

		// Assert
		expect(ids(scope)).toEqual(["solve"]);
		expect(scope.loopInput).toEqual(NETWORK);
		expect(scope.loopItem).toBeUndefined();
	});

	test("offers a step after a loop the loop, not the steps inside it", () => {
		// Act
		const scope = scopeAt(RAISE_GAS, "save");

		// Assert
		expect(ids(scope)).toEqual(["load", "raise-loop"]);
		expect(scope.loopInput).toBeUndefined();
	});

	test("types a loop that stops at its limit as what it starts with", () => {
		// Act
		const scope = scopeAt(RAISE_GAS, "save");

		// Assert
		expect(scope.outputs[1]?.type).toEqual(NETWORK);
	});

	test("types a loop that carries on at its limit as a loop result", () => {
		// Arrange
		const form = {
			...RAISE_GAS,
			steps: RAISE_GAS.steps.map((node) =>
				node.kind === "loop_until"
					? { ...node, on_limit: "continue" as const }
					: node,
			),
		};

		// Act
		const scope = scopeAt(form, "save");

		// Assert
		expect(scope.outputs[1]?.type).toMatchObject({
			kind: "model",
			fields: [
				{ name: "value", type: NETWORK },
				{ name: "is_converged", type: { kind: "boolean" } },
			],
		});
		expect(offered(scope).fitting).toEqual(
			expect.arrayContaining(["raise-loop.value", "raise-loop.is_converged"]),
		);
	});

	test("offers a step after a condition the condition, not its branches", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			conditionNode("if", true, [step("a")], [step("b")]),
			step("after"),
		]);

		// Act
		const scope = scopeAt(form, "after");

		// Assert
		expect(ids(scope)).toEqual(["load", "if"]);
	});

	test("offers a step in one branch the steps before the condition, not the other branch", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			conditionNode("if", true, [step("a")], [step("b")]),
		]);

		// Act
		const scope = scopeAt(form, "b");

		// Assert
		expect(ids(scope)).toEqual(["load"]);
	});

	test("types a condition as its then branch's last step", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			conditionNode(
				"if",
				true,
				[step("a", "workflow.calculate")],
				[step("b", "workflow.calculate")],
			),
			step("after"),
		]);

		// Act
		const scope = scopeAt(form, "after");

		// Assert
		expect(scope.outputs[1]?.type.kind).toBe("number");
	});

	test("types a condition with an empty then branch as what flows into it", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			conditionNode("if", true, []),
			step("after"),
		]);

		// Act
		const scope = scopeAt(form, "after");

		// Assert
		expect(scope.outputs[1]?.type).toEqual(NETWORK);
	});

	test("offers the item only in the body of a for each", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			{
				kind: "for_each",
				id: "each",
				items: { $var: "years" },
				body: [
					step("inner"),
					{
						kind: "loop_until",
						id: "until",
						max_passes: 3,
						on_limit: "stop",
						body: [step("deep")],
					},
				],
			},
		]);

		// Act
		const inner = scopeAt(form, "inner");
		const deep = scopeAt(form, "deep");

		// Assert
		expect(inner.loopItem).toBeDefined();
		expect(deep.loopItem).toBeUndefined();
		expect(deep.loopInput).toEqual(NETWORK);
		expect(ids(deep)).toEqual([]);
	});

	test("offers the loop input in a condition inside a loop body, and nowhere outside a loop", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			{
				kind: "loop_until",
				id: "until",
				max_passes: 3,
				on_limit: "stop",
				body: [conditionNode("if", true, [step("inside")])],
			},
		]);

		// Act
		const inside = scopeAt(form, "inside");
		const load = scopeAt(form, "load");

		// Assert
		expect(inside.loopInput).toEqual(NETWORK);
		expect(load.loopInput).toBeUndefined();
	});

	test("offers a step neither its own output nor a later step's", () => {
		// Act
		const scope = scopeAt(RAISE_GAS, "load");

		// Assert
		expect(ids(scope)).toEqual([]);
	});
});

describe("inside a function", () => {
	const signatures = buildSignatures(TOP_UP_GAS, TOP_UP_GAS_SIGNATURES);

	test("reads a function's parameters from the form when its last signature is stale", () => {
		// Arrange
		const form = {
			...TOP_UP_GAS,
			functions: (TOP_UP_GAS.functions ?? []).map((held) => ({
				...held,
				parameters: held.parameters.map((parameter) =>
					parameter.name === "mw" ? { ...parameter, name: "power" } : parameter,
				),
			})),
		};

		// Act
		const signature = describeSignature(form, "add-gas", signatures);

		// Assert
		expect(signature?.parameters.map((parameter) => parameter.name)).toEqual([
			"net",
			"power",
		]);
		expect(signature?.parameters[0]?.is_keyword_only).toBe(false);
		expect(signature?.parameters[1]?.type.kind).toBe("number");
		expect(signature?.output.kind).toBe("unknown");
	});

	test("types a parameter retyped since the last check by the form", () => {
		// Arrange
		const form = {
			...TOP_UP_GAS,
			functions: (TOP_UP_GAS.functions ?? []).map((held) => ({
				...held,
				parameters: held.parameters.map((parameter) =>
					parameter.name === "net"
						? { ...parameter, type: "float" }
						: parameter,
				),
			})),
		};

		// Act
		const signature = describeSignature(form, "add-gas", signatures);

		// Assert
		expect(signature?.parameters[0]?.type.kind).toBe("number");
		expect(signature?.parameters[0]?.is_keyword_only).toBe(true);
		expect(signature?.output.kind).toBe("unknown");
	});

	test("gives a new function no signature of a function that held its name", () => {
		// Arrange
		const form = {
			...TOP_UP_GAS,
			functions: [
				{
					name: "add-gas",
					parameters: ADD_GAS.parameters,
					steps: [],
					result: null,
				},
			],
		};

		// Act
		const signature = describeSignature(form, "add-gas", signatures);

		// Assert
		expect(signature?.output.kind).toBe("unknown");
	});

	test("keeps the checked signature of a function unchanged since that check", () => {
		// Act
		const signature = describeSignature(TOP_UP_GAS, "add-gas", signatures);

		// Assert
		expect(signature).toBe(TOP_UP_GAS_SIGNATURES[0]);
	});

	test("scopes a function's step to its parameters", () => {
		// Act
		const scope = findScope(TOP_UP_GAS, STEPS, "add-gas-change", signatures);

		// Assert
		expect(scope?.params?.map((param) => param.name)).toEqual(["net", "mw"]);
		expect(scope?.outputs).toEqual([]);
	});

	test("offers parameters, never inputs, inside a function", () => {
		// Arrange
		const scope = findScope(TOP_UP_GAS, STEPS, "add-gas-change", signatures);
		if (scope === undefined) throw new Error("No add-gas-change");

		// Act
		const { fitting, other } = listReferenceOffers(scope, TOP_UP_GAS.variables);

		// Assert
		const offers = [...fitting, ...other];
		expect(offers).toContainEqual(
			expect.objectContaining({
				reference: { kind: "param", name: "mw" },
				group: "parameters",
			}),
		);
		expect(offers.some((offer) => offer.reference.kind === "var")).toBe(false);
	});

	test("refuses a parameter named for a keyword of the loop its step is in", () => {
		// Arrange
		const form: WorkflowForm = {
			...TOP_UP_GAS,
			functions: [
				{
					name: "add-gas",
					parameters: [
						{ name: "net", type: "Network" },
						{ name: "max_passes", type: "int" },
						{ name: "mw", type: "float" },
					],
					steps: [
						{
							kind: "loop_until",
							id: "fn-loop",
							max_passes: 3,
							on_limit: "stop",
							body: [
								{ kind: "step", id: "fn-change", step: "workflow.change" },
							],
						},
					],
					result: null,
				},
			],
		};
		const scope = findScope(form, STEPS, "fn-change", signatures);
		if (scope === undefined) throw new Error("No fn-change");

		// Act
		const { fitting, other } = listReferenceOffers(scope, form.variables);

		// Assert
		const takenBy = Object.fromEntries(
			[...fitting, ...other]
				.filter((offer) => offer.group === "parameters")
				.map((offer) => [formatReference(offer.reference), offer.takenBy]),
		);
		expect(takenBy).toEqual({
			net: undefined,
			max_passes: "fn-loop",
			mw: undefined,
		});
		expect(
			isReadable(scope, form.variables, { kind: "param", name: "max_passes" }),
		).toBe(false);
		expect(
			isReadable(scope, form.variables, { kind: "param", name: "mw" }),
		).toBe(true);
	});

	test("flows a first Network parameter into a function's first step", () => {
		// Act
		const { type } = findFlowingAt(
			TOP_UP_GAS,
			STEPS,
			{ block: functionBlock("add-gas"), index: 0 },
			signatures,
		);

		// Assert
		expect(type).toEqual(NETWORK);
	});

	test("types a call's output by its signature", () => {
		// Act
		const { scope } = findFlowingAt(
			TOP_UP_GAS,
			STEPS,
			{ block: ROOT, index: 3 },
			signatures,
		);

		// Assert
		expect(
			scope.outputs.find((output) => output.id === "head-start")?.type,
		).toEqual(NETWORK);
	});

	test("types a call with no signature as unknown", () => {
		// Act
		const { scope } = findFlowingAt(
			TOP_UP_GAS,
			STEPS,
			{ block: ROOT, index: 3 },
			new Map(),
		);

		// Assert
		expect(
			scope.outputs.find((output) => output.id === "head-start")?.type,
		).toEqual(UNKNOWN_TYPE);
	});

	test("types a function by the form once a function it calls changes", () => {
		// Arrange
		const outer = {
			name: "outer",
			parameters: [{ name: "net", type: "Network" }],
			steps: [{ kind: "call" as const, id: "outer-add", function: "add-gas" }],
			result: { $output: "outer-add" },
		};
		const form: WorkflowForm = {
			...TOP_UP_GAS,
			functions: [...(TOP_UP_GAS.functions ?? []), outer],
		};
		const checked = buildSignatures(form, [
			...TOP_UP_GAS_SIGNATURES,
			...TOP_UP_GAS_SIGNATURES.map((held) => ({ ...held, name: "outer" })),
		]);
		const changed: WorkflowForm = {
			...form,
			functions: (form.functions ?? []).map((held) =>
				held.name === "add-gas" ? { ...held, result: null } : held,
			),
		};

		// Act
		const signature = describeSignature(changed, "outer", checked);

		// Assert
		expect(describeSignature(form, "outer", checked)?.output.kind).toBe(
			"network",
		);
		expect(signature?.output.kind).toBe("unknown");
	});
});

describe("listReferenceOffers", () => {
	test("never offers the pass number to a step", () => {
		// Act
		const { fitting, other } = listReferenceOffers(
			scopeAt(RAISE_GAS, "raise"),
			RAISE_GAS.variables,
		);

		// Assert
		expect(
			[...fitting, ...other].some(
				({ reference }) => reference.kind === "pass_number",
			),
		).toBe(false);
	});

	test("offers the fields of a model output", () => {
		// Act
		const { fitting } = offered(scopeAt(RAISE_GAS, "raise"));

		// Assert
		expect(fitting).toEqual(
			expect.arrayContaining(["solve", "solve.network", "solve.is_feasible"]),
		);
	});

	test("names the loop that takes an input's name as a keyword, in its body and its test", () => {
		// Arrange
		const variables = [
			...RAISE_GAS.variables,
			{ name: "max_passes", type: "int" },
			{ name: "items", type: "int" },
		];
		const form: WorkflowForm = { ...RAISE_GAS, variables };
		const takenBy = (scope: Scope, isLoopTest = false) => {
			const { fitting, other } = listReferenceOffers(
				scope,
				variables,
				undefined,
				{ isLoopTest },
			);
			return Object.fromEntries(
				[...fitting, ...other]
					.filter((offer) => offer.group === "inputs")
					.map((offer) => [formatReference(offer.reference), offer.takenBy]),
			);
		};

		// Act
		const body = takenBy(scopeAt(form, "raise"));
		const test = takenBy(findTestScope(form, STEPS, "raise-loop"), true);
		const outside = takenBy(scopeAt(form, "save"));

		// Assert
		expect(body).toEqual({
			base: undefined,
			gas_price: undefined,
			max_passes: "raise-loop",
			items: undefined,
		});
		expect(test).toEqual(body);
		expect(Object.values(outside).every((loop) => loop === undefined)).toBe(
			true,
		);
	});

	test("offers what fits first and the rest apart", () => {
		// Arrange
		const form = formOf([
			step("load", "workflow.load"),
			step("solve", "workflow.solve"),
			step("calculate", "workflow.calculate"),
			step("here"),
		]);

		// Act
		const { fitting, other } = offered(scopeAt(form, "here"), NETWORK);

		// Assert
		expect(fitting).toEqual(["load", "solve.network"]);
		expect(other).toContain("calculate");
		expect(other).toContain("base");
	});

	test("fits a whole number where a number is wanted, and anything where nothing is known", () => {
		// Assert
		expect(
			isFitting(
				{ kind: "integer", is_nullable: false },
				{ kind: "number", is_nullable: false },
			),
		).toBe(true);
		expect(isFitting(UNKNOWN_TYPE, NETWORK)).toBe(true);
		expect(
			isFitting({ kind: "string", is_nullable: false }, UNKNOWN_TYPE),
		).toBe(true);
		expect(isFitting({ kind: "string", is_nullable: false }, NETWORK)).toBe(
			false,
		);
	});

	test.each([
		["integer", "number", true],
		["number", "integer", false],
		["boolean", "integer", true],
		["boolean", "number", true],
		["integer", "boolean", false],
		["mapping", "mapping", true],
		["string", "mapping", false],
		["model", "mapping", false],
		["list", "tuple", false],
		["tuple", "list", false],
	] as const)(
		"%s fits where %s is wanted: %s, as the server's check rules",
		(kind, wanted, fits) => {
			// Act
			const fitting = isFitting(
				{ kind, is_nullable: false },
				{ kind: wanted, is_nullable: false },
			);

			// Assert
			expect(fitting).toBe(fits);
		},
	);

	test("fits a value that may be null only where null is wanted too", () => {
		// Arrange
		const nullable = { kind: "number", is_nullable: true } as const;
		const plain = { kind: "number", is_nullable: false } as const;

		// Assert
		expect(isFitting(nullable, plain)).toBe(false);
		expect(isFitting(nullable, nullable)).toBe(true);
		expect(isFitting(plain, nullable)).toBe(true);
		expect(isFitting({ ...UNKNOWN_TYPE, is_nullable: true }, plain)).toBe(true);
	});

	test.each([
		["a list of whole numbers", ["integer"], ["integer"], true],
		["a list of numbers", ["integer"], ["number"], false],
		["a list of text", ["string"], ["integer"], false],
		["a list of nothing known", undefined, ["integer"], true],
		["a tuple of two", ["integer", "string"], ["integer"], false],
	] as const)(
		"fits %s into a list only when the items are the same: %s",
		(_, sourceItems, wantedItems, fits) => {
			// Arrange
			const items = (
				kinds: readonly WorkflowStepValueType["kind"][] | undefined,
			) => kinds?.map((kind) => ({ kind, is_nullable: false }));

			// Act
			const fitting = isFitting(
				{ kind: "list", is_nullable: false, items: items(sourceItems) },
				{ kind: "list", is_nullable: false, items: items(wantedItems) },
			);

			// Assert
			expect(fitting).toBe(fits);
		},
	);

	test("fits a choice only where its values are the same", () => {
		// Arrange
		const choice = (...allowed_values: string[]) =>
			({ kind: "enum", is_nullable: false, allowed_values }) as const;

		// Assert
		expect(
			isFitting(choice("fail", "continue"), choice("continue", "fail")),
		).toBe(true);
		expect(isFitting(choice("fail", "continue"), choice("a", "b"))).toBe(false);
	});

	test("fits a model into a model by its kind alone", () => {
		// Arrange
		const model = (name: string): WorkflowStepValueType => ({
			kind: "model",
			is_nullable: false,
			fields: [{ name, type: { kind: "string", is_nullable: false } }],
		});

		// Assert
		expect(isFitting(model("a"), model("b"))).toBe(true);
	});

	test("fits a value that may be null into a nullable one only when the kinds are the same", () => {
		// Arrange
		const maybe = (kind: "integer" | "number") =>
			({ kind, is_nullable: true }) as const;

		// Assert
		expect(isFitting(maybe("integer"), maybe("number"))).toBe(false);
		expect(isFitting(maybe("number"), maybe("number"))).toBe(true);
		expect(
			isFitting({ kind: "integer", is_nullable: false }, maybe("number")),
		).toBe(true);
	});

	test.each([
		["a whole number", { kind: "integer", is_nullable: false }, true],
		["text that may be null", { kind: "string", is_nullable: true }, true],
		["a number", { kind: "number", is_nullable: false }, true],
		["yes or no", { kind: "boolean", is_nullable: false }, true],
		["nothing known", UNKNOWN_TYPE, true],
		["a network", NETWORK, false],
		["a model", { kind: "model", is_nullable: false }, false],
		["a list", { kind: "list", is_nullable: false }, false],
	] as const)("fits %s where a scalar is wanted: %s", (_, type, fits) => {
		// Assert
		expect(isFitting(type, "scalar")).toBe(fits);
	});

	test("cannot read a step that was deleted or an input that was removed", () => {
		// Arrange
		const form = { ...RAISE_GAS, steps: RAISE_GAS.steps.slice(1) };
		const scope = scopeAt(form, "save");

		// Act
		const readsLoad = isReadable(scope, form.variables, {
			kind: "output",
			step: "load",
			attributes: [],
		});
		const readsGone = isReadable(scope, [], { kind: "var", name: "base" });

		// Assert
		expect(readsLoad).toBe(false);
		expect(readsGone).toBe(false);
		expect(
			isReadable(scope, form.variables, { kind: "var", name: "base" }),
		).toBe(true);
	});

	test("cannot read in a loop's test an input the loop takes as a keyword", () => {
		// Arrange
		const variables = [
			...RAISE_GAS.variables,
			{ name: "max_passes", type: "int" },
		];
		const form: WorkflowForm = { ...RAISE_GAS, variables };
		const reference = { kind: "var", name: "max_passes" } as const;

		// Act
		const inTest = isReadable(
			findTestScope(form, STEPS, "raise-loop"),
			variables,
			reference,
			true,
		);
		const outside = isReadable(scopeAt(form, "save"), variables, reference);

		// Assert
		expect(inTest).toBe(false);
		expect(outside).toBe(true);
	});
});

describe("isLoopKept", () => {
	const calculate = (id: string): WorkflowNode => ({
		kind: "step",
		id,
		step: "workflow.calculate",
		keywords: { expression: "1" },
	});

	const stoppingWith = (value: string | number | boolean | null) =>
		formOf([
			calculate("cost"),
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					calculate("next"),
					{ kind: "finished_when", condition: true, value },
				],
			},
		]);

	test.each([
		["a whole number", 5, true],
		["a number", 1.5, true],
		["a text", "high", false],
		["a true or false", true, false],
		["nothing", null, false],
	] as const)(
		"keeps a loop over a number that stops with %s: %s",
		(_, value, kept) => {
			// Act
			const isKept = isLoopKept(stoppingWith(value), STEPS, "again");

			// Assert
			expect(isKept).toBe(kept);
		},
	);

	test("keeps a for each only when its last step gives back what it starts from", () => {
		// Arrange
		const over = (body: WorkflowNode[]) =>
			formOf([
				step("load", "workflow.load"),
				{ kind: "for_each", id: "each", items: { $var: "base" }, body },
			]);

		// Act
		const solved = isLoopKept(
			over([step("solve", "workflow.solve")]),
			STEPS,
			"each",
		);
		const changed = isLoopKept(over([step("change")]), STEPS, "each");
		const empty = isLoopKept(over([]), STEPS, "each");

		// Assert
		expect(solved).toBe(false);
		expect(changed).toBe(true);
		expect(empty).toBe(true);
	});
});

const LOOP_BODY = { owner: "raise-loop", branch: "body" } as const;

const removed = (form: WorkflowForm, id: string) => {
	const removal = removeNode(form, id, () => true);
	if (!("form" in removal)) throw new Error(`${id} not deleted`);
	return removal.form;
};

test("finds the loop whose stop test reads a step moved out of its body", () => {
	// Act
	const moved = moveToGap(RAISE_GAS, "solve", { block: ROOT, after: "load" });

	// Assert
	expect(findStopTestBreak(RAISE_GAS, moved, STEPS)).toBe("raise-loop");
});

test("finds the loop whose stop test reads a deleted step", () => {
	// Act
	const next = removed(RAISE_GAS, "solve");

	// Assert
	expect(findStopTestBreak(RAISE_GAS, next, STEPS)).toBe("raise-loop");
});

test("finds no break when a moved step is one no stop test reads", () => {
	// Act
	const moved = moveToGap(RAISE_GAS, "raise", { block: ROOT, after: "save" });

	// Assert
	expect(findStopTestBreak(RAISE_GAS, moved, STEPS)).toBeUndefined();
});

test("finds no break in a stop test that already read what it cannot", () => {
	// Arrange
	const form = moveToGap(RAISE_GAS, "solve", { block: ROOT, after: "load" });

	// Act
	const moved = moveToGap(form, "raise", { block: LOOP_BODY, after: null });

	// Assert
	expect(findStopTestBreak(form, moved, STEPS)).toBeUndefined();
});

test("finds no break when a swap reorders a loop's stop tests and each reads what it did", () => {
	// Arrange
	const form = formOf([
		{
			kind: "loop_until",
			id: "loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				step("a", "workflow.solve"),
				{
					kind: "finished_when",
					condition: { $output: "gone", attributes: ["is_feasible"] },
					value: { $loop_input: {} },
				},
				step("b", "workflow.solve"),
				{
					kind: "finished_when",
					condition: { $output: "b", attributes: ["is_feasible"] },
					value: { $loop_input: {} },
				},
			],
		},
	]);

	// Act
	const moved = moveToGap(form, "a", {
		block: { owner: "loop", branch: "body" },
		after: "b",
	});

	// Assert
	expect(findStopTestBreak(form, moved, STEPS)).toBeUndefined();
});

test("finds the loop whose stop test reads a field of a step that a move changes the type of", () => {
	// Arrange
	const form = formOf([
		{
			kind: "loop_until",
			id: "raise-loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				step("calculate", "workflow.calculate"),
				step("solve", "workflow.solve"),
				conditionNode("branch", { $var: "gas_price" }, []),
				{
					kind: "finished_when",
					condition: { $output: "branch", attributes: ["is_feasible"] },
					value: { $loop_input: {} },
				},
			],
		},
	]);

	// Act
	const moved = moveToGap(form, "solve", { block: LOOP_BODY, after: null });

	// Assert
	expect(findStopTestBreak(form, moved, STEPS)).toBe("raise-loop");
});

test("does not count an ordering of a read of unknown type against a stop test", () => {
	// Arrange
	const loop: WorkflowNode = {
		kind: "loop_until",
		id: "raise-loop",
		max_passes: 10,
		on_limit: "stop",
		body: [
			step("solve", "workflow.solve"),
			{
				kind: "finished_when",
				condition: {
					$compare: { left: { $loop_input: {} }, operator: ">", right: 5 },
				},
				value: { $loop_input: {} },
			},
		],
	};
	const form = formOf([loop]);
	const next = formOf([step("load", "workflow.load"), loop]);

	// Act
	const found = findStopTestBreak(form, next, STEPS);

	// Assert
	expect(found).toBe("raise-loop");
});

test("finds no break in a stop test that already ordered a read of unknown type against a written yes-or-no", () => {
	// Arrange
	const form = formOf([
		{
			kind: "loop_until",
			id: "raise-loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				step("solve", "workflow.solve"),
				{
					kind: "finished_when",
					condition: {
						$all: [
							{ $output: "solve", attributes: ["is_feasible"] },
							{
								$compare: {
									left: { $loop_input: {} },
									operator: ">",
									right: true,
								},
							},
						],
					},
					value: { $loop_input: {} },
				},
			],
		},
	]);

	// Act
	const moved = moveToGap(form, "solve", { block: ROOT, after: null });

	// Assert
	expect(findStopTestBreak(form, moved, STEPS)).toBeUndefined();
});
