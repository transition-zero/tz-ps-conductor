import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { describe, expect, test } from "vitest";
import {
	findSaveTargetProblems,
	joinProblems,
	type PlaceableError,
	placeProblem,
	problemSpan,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { RAISE_GAS, TOP_UP_GAS } from "@/test/workflows";

const refusal = (fields: Partial<PlaceableError>): PlaceableError => ({
	location: "",
	message: "refused",
	step_id: null,
	parameter: null,
	...fields,
});

const withSave = (keywords: Record<string, unknown>): WorkflowForm => ({
	...RAISE_GAS,
	steps: [
		...RAISE_GAS.steps.slice(0, -1),
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: keywords as never,
		},
	],
});

describe("placeProblem", () => {
	test("places a refusal on its step and parameter", () => {
		// Act
		const problem = placeProblem(
			refusal({
				message: "Amount needs a number.",
				step_id: "raise",
				parameter: "p_nom",
			}),
			RAISE_GAS,
			"check",
		);

		// Assert
		expect(problem).toEqual({
			message: "Amount needs a number.",
			stepId: "raise",
			parameter: "p_nom",
			source: "check",
		});
	});

	test("finds the step from the location when the refusal names none", () => {
		// Act
		const problem = placeProblem(
			refusal({ location: "body.workflow.steps.1.body.2.keywords.p_nom" }),
			RAISE_GAS,
			"save",
		);

		// Assert
		expect(problem.stepId).toBe("raise");
	});

	test.each([
		"body.workflow.steps.1.keywords.p_nom",
		"body.workflow.steps.1.keywords.id",
	])("finds the step from %s, not from a value with an id", (location) => {
		// Arrange
		const form: WorkflowForm = {
			...RAISE_GAS,
			steps: [
				...RAISE_GAS.steps.slice(0, 1),
				{
					kind: "step",
					id: "raise",
					step: "workflow.change",
					keywords: { p_nom: { id: "load" }, id: "load" } as never,
				},
			],
		};

		// Act
		const problem = placeProblem(refusal({ location }), form, "check");

		// Assert
		expect(problem.stepId).toBe("raise");
	});

	test.each([
		["body.workflow.steps.1.body.2.keywords.p_nom", "p_nom"],
		["body.workflow.steps.1.body.2.keywords.p_nom.left", "p_nom"],
		["body.workflow.steps.1.body.2", undefined],
		["body.workflow.steps.1.max_passes", undefined],
	])(
		"finds the parameter from %s when the refusal names none",
		(location, parameter) => {
			// Act
			const problem = placeProblem(
				refusal({ location, message: "needs a number" }),
				RAISE_GAS,
				"save",
			);

			// Assert
			expect(problem.parameter).toBe(parameter);
		},
	);

	test("takes the parameter a missing-argument message quotes", () => {
		// Act
		const problem = placeProblem(
			refusal({
				message: "step 'load': missing a required argument: 'version'",
				step_id: "load",
			}),
			RAISE_GAS,
			"check",
		);

		// Assert
		expect(problem.parameter).toBe("version");
	});

	test("leaves a problem unplaced when its step is gone", () => {
		// Act
		const problem = placeProblem(
			refusal({ message: "Gone.", step_id: "gone", parameter: "p_nom" }),
			RAISE_GAS,
			"check",
		);

		// Assert
		expect(problem).toEqual({ message: "Gone.", source: "check" });
	});
});

describe("placeProblem inside functions", () => {
	test("places a refusal inside a function on its step", () => {
		// Act
		const problem = placeProblem(
			refusal({
				location: "body.workflow.functions.0.steps.0.keywords.p_nom",
			}),
			TOP_UP_GAS,
			"check",
		);

		// Assert
		expect(problem).toEqual({
			message: "refused",
			stepId: "add-gas-change",
			parameter: "p_nom",
			source: "check",
		});
	});

	test("places a refusal on a call's argument", () => {
		// Act
		const problem = placeProblem(
			refusal({ location: "body.workflow.steps.1.arguments.mw" }),
			TOP_UP_GAS,
			"check",
		);

		// Assert
		expect(problem).toEqual({
			message: "refused",
			stepId: "head-start",
			parameter: "mw",
			source: "check",
		});
	});

	test("places a refusal on a call's input on its first parameter", () => {
		// Act
		const problem = placeProblem(
			refusal({ location: "body.workflow.steps.2.body.2.input" }),
			TOP_UP_GAS,
			"check",
		);

		// Assert
		expect(problem).toEqual({
			message: "refused",
			stepId: "top-up",
			parameter: "net",
			source: "check",
		});
	});

	test("places a refusal on the function itself", () => {
		// Act
		const onResult = placeProblem(
			refusal({ location: "body.workflow.functions.0.result" }),
			TOP_UP_GAS,
			"check",
		);
		const onParameter = placeProblem(
			refusal({ location: "body.workflow.functions.0.parameters.1" }),
			TOP_UP_GAS,
			"check",
		);

		// Assert
		expect(onResult).toEqual({
			message: "refused",
			functionName: "add-gas",
			field: "result",
			source: "check",
		});
		expect(onParameter).toEqual({
			message: "refused",
			functionName: "add-gas",
			field: "parameters",
			parameter: "mw",
			source: "check",
		});
	});
});

describe("problemSpan", () => {
	const problem = (fields: Partial<WorkflowProblem>): WorkflowProblem => ({
		message: "refused",
		source: "check",
		...fields,
	});

	test("spans an expression from the position the error gives", () => {
		// Act
		const span = problemSpan(
			problem({ position: 4, end: 12 }),
			"sum(Generatr.p)",
		);

		// Assert
		expect(span).toEqual({ start: 4, end: 12 });
	});

	test('spans an expression from "at position N" in the message, to the end of the word', () => {
		// Act
		const span = problemSpan(
			problem({ message: "Refused on PyPSA at position 4: no Generatr." }),
			"sum(Generatr.p)",
		);

		// Assert
		expect(span).toEqual({ start: 4, end: 12 });
	});

	test("counts the position in code points", () => {
		// Act
		const span = problemSpan(
			problem({ message: "Unknown name at position 5." }),
			"é😀 + Gen",
		);

		// Assert
		expect(span).toEqual({ start: 6, end: 9 });
	});

	test("marks the one character at a position that starts no word", () => {
		// Act
		const span = problemSpan(
			problem({ message: "Unexpected at position 4." }),
			"a + + b",
		);

		// Assert
		expect(span).toEqual({ start: 4, end: 5 });
	});

	test("spans nothing when neither gives a position", () => {
		// Act
		const span = problemSpan(problem({}), "sum(Generatr.p)");

		// Assert
		expect(span).toBeUndefined();
	});
});

test("finds a Save step that saves to no network, and one that saves to both", () => {
	// Arrange
	const base = { $var: "base" };

	// Act
	const none = findSaveTargetProblems(withSave({ as_new_version_of: null }));
	const both = findSaveTargetProblems(
		withSave({ as_new_version_of: base, as_new_network: base }),
	);
	const one = findSaveTargetProblems(RAISE_GAS);

	// Assert
	expect(none).toEqual([
		{ stepId: "save", parameter: "as_new_version_of", kind: "none" },
	]);
	expect(both).toEqual([
		{ stepId: "save", parameter: "as_new_version_of", kind: "both" },
	]);
	expect(one).toEqual([]);
});

test("finds a Save step with no target inside a function", () => {
	// Arrange
	const [addGas] = TOP_UP_GAS.functions ?? [];
	if (addGas === undefined) throw new Error("No add-gas");
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			{
				...addGas,
				steps: [
					...addGas.steps,
					{ kind: "step", id: "add-gas-save", step: "workflow.save" },
				],
			},
		],
	};

	// Act
	const problems = findSaveTargetProblems(form);

	// Assert
	expect(problems).toEqual([
		expect.objectContaining({ stepId: "add-gas-save", kind: "none" }),
	]);
});

test("shows a save problem the check also found once", () => {
	// Arrange
	const check: WorkflowProblem = {
		message: "Amount needs a number.",
		stepId: "raise",
		parameter: "p_nom",
		source: "check",
	};
	const other: WorkflowProblem = { message: "Other.", source: "save" };
	const client: WorkflowProblem = { message: "Client.", source: "client" };

	// Act
	const joined = joinProblems(
		check,
		[{ ...check, source: "save" }, other],
		[client],
	);

	// Assert
	expect(joined).toEqual([check, other, client]);
});

test("keeps a save problem at another span of the parameter the check refused", () => {
	// Arrange
	const at = (position: number, end: number): WorkflowProblem => ({
		message: "No such component.",
		stepId: "cost",
		parameter: "expression",
		position,
		end,
		source: "save",
	});
	const check: WorkflowProblem = { ...at(4, 12), source: "check" };

	// Act
	const joined = joinProblems(check, [at(4, 12), at(20, 28)], []);

	// Assert
	expect(joined).toEqual([check, at(20, 28)]);
});
