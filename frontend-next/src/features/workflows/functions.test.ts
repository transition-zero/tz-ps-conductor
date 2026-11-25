import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { describe, expect, it } from "vitest";
import { findNode, readFunctions } from "@/features/workflows/form";
import {
	countUses,
	fromWireForm,
	inlineCall,
	makeFunction,
	removeParameter,
	renameParameter,
	toWireForm,
} from "@/features/workflows/functions";
import { checkForm } from "@/test/demo/check";
import { generateCode } from "@/test/demo/codegen";
import { planRun, readNodes } from "@/test/demo/simulation";
import { TOP_UP_GAS } from "@/test/demo/workflows";

const NETWORK = { kind: "network", is_optional: false } as const;

const form: WorkflowForm = {
	name: "made",
	variables: [],
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: { $add: { $output: "calc" } },
			},
		},
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			input: { $output: "raise" },
		},
	],
};

describe("making a function", () => {
	it("turns a step into a call, its outside reads into parameters", () => {
		// Act
		const made = makeFunction(
			form,
			"raise",
			{
				outputs: [{ id: "calc", type: { kind: "number", is_optional: false } }],
				loops: [],
			},
			NETWORK,
		);

		// Assert
		if (made === undefined) throw new Error("not made");
		const [held] = readFunctions(made.form);
		expect(held?.parameters).toEqual([
			{ name: "net", type: "Network" },
			{ name: "calc", type: "float" },
		]);
		expect(held?.steps[0]).toMatchObject({
			keywords: { p_nom: { $add: { $param: "calc" } } },
		});
		expect(findNode(made.form, made.callId)).toMatchObject({
			step: `function:${made.functionId}`,
			keywords: { calc: { $output: "calc" } },
		});
		expect(findNode(made.form, "save")).toMatchObject({
			input: { $output: made.callId },
		});
	});

	it("inlines a call back to the steps it stood for", () => {
		// Arrange
		const made = makeFunction(
			form,
			"raise",
			{ outputs: [], loops: [] },
			NETWORK,
		);
		if (made === undefined) throw new Error("not made");

		// Act
		const inlined = inlineCall(made.form, made.callId);

		// Assert
		expect(countUses(inlined, made.functionId)).toBe(0);
		const back = inlined.steps[1];
		expect(back).toMatchObject({
			step: "workflow.change",
			keywords: { p_nom: { $add: { $output: "calc" } } },
		});
		expect(findNode(inlined, "save")).toMatchObject({
			input: { $output: back?.kind === "step" ? back.id : "" },
		});
	});
});

describe("a function's parameters", () => {
	const editable = fromWireForm(TOP_UP_GAS);

	it("renames a parameter in its steps and in every call", () => {
		// Act
		const renamed = renameParameter(editable, "add-gas", "mw", "megawatts");

		// Assert
		expect(JSON.stringify(readFunctions(renamed))).toContain(
			'{"$param":"megawatts"}',
		);
		expect(findNode(renamed, "head-start")).toMatchObject({
			keywords: { megawatts: 10 },
		});
	});

	it("removes a parameter from every call", () => {
		// Act
		const removed = removeParameter(editable, "add-gas", "mw");

		// Assert
		expect(findNode(removed, "top-up")).toMatchObject({ keywords: {} });
	});
});

describe("the demo server's functions", () => {
	it("round-trips the wire form, checks it, writes its code and runs calls under their keys", () => {
		// Arrange
		const editable = fromWireForm(TOP_UP_GAS);

		// Act
		const wire = toWireForm(editable);
		const plan = planRun(wire, 0);
		const nodes = readNodes(wire, plan, plan.end, plan.status);

		// Assert
		expect(wire).toEqual(TOP_UP_GAS);
		expect(checkForm(wire)).toBeUndefined();
		expect(generateCode(wire)).toContain(
			"def add_gas(net: Network, mw: float = 10) -> Network:",
		);
		expect(nodes.nodes.map((node) => node.step_key)).toContain(
			"top-up-loop/1/top-up/add-gas-change",
		);
		expect(plan.status).toBe("succeeded");
	});
});
