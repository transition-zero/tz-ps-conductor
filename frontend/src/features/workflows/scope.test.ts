import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { describe, expect, test } from "vitest";
import { removeNode } from "@/features/workflows/form";
import {
	findScope,
	isFitting,
	isReadable,
	listReferenceOffers,
	type Scope,
	UNKNOWN_TYPE,
} from "@/features/workflows/scope";
import { formatReference } from "@/features/workflows/values";
import {
	conditionNode,
	EXTRA_STEPS,
	RAISE_GAS,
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

	test("cannot read a step that was deleted or an input that was removed", () => {
		// Arrange
		const form = removeNode(RAISE_GAS, "load");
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
});
