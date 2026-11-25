import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { describe, expect, it } from "vitest";
import { findNode, readFunctions } from "@/features/workflows/form";
import {
	countUses,
	fromWireForm,
	inlineCall,
	isFunctionName,
	isParameterName,
	makeFunction,
	removeParameter,
	renameFunction,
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
		expect(made.functionId).toBe("raise-gas");
		expect(held?.steps[0]).toMatchObject({
			id: "raise-gas-change",
			keywords: { p_nom: { $add: { $param: "calc" } } },
		});
		expect(held?.result).toEqual({ $output: "raise-gas-change" });
		expect(findNode(made.form, "raise")).toMatchObject({
			step: "function:raise-gas",
			keywords: { calc: { $output: "calc" } },
		});
		expect(findNode(made.form, "save")).toMatchObject({
			input: { $output: "raise" },
		});
	});

	it("names a function clear of the workflow's own name", () => {
		// Act
		const made = makeFunction(
			{ ...form, name: "raise-gas" },
			"raise",
			{ outputs: [], loops: [] },
			NETWORK,
		);

		// Assert
		expect(made?.functionId).toBe("change-gas");
	});

	it("makes a step that reads the loop input take it as its network, net", () => {
		// Arrange
		const inLoop: WorkflowForm = {
			...form,
			steps: [
				{
					kind: "loop_until",
					id: "loop",
					max_passes: 3,
					on_limit: "stop",
					body: [
						{
							kind: "step",
							id: "raise",
							step: "workflow.change",
							input: { $loop_input: {} },
							keywords: { component_type: "Generator", name: "gas" },
						},
					],
				},
			],
		};

		// Act
		const made = makeFunction(
			inLoop,
			"raise",
			{ outputs: [], loops: [] },
			NETWORK,
		);

		// Assert
		expect(readFunctions(made?.form ?? inLoop)[0]?.parameters).toEqual([
			{ name: "net", type: "Network" },
		]);
		expect(findNode(made?.form ?? inLoop, "raise")).toMatchObject({
			input: { $loop_input: {} },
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

	it("renames a function, whose id is its name, and every call of it", () => {
		// Act
		const renamed = renameFunction(editable, "add-gas", "top-up-by");

		// Assert
		expect(readFunctions(renamed)[0]).toMatchObject({
			id: "top-up-by",
			name: "top-up-by",
		});
		expect(findNode(renamed, "top-up")).toMatchObject({
			step: "function:top-up-by",
		});
	});

	it("takes the names the server takes", () => {
		// Assert
		expect(isParameterName("step_mw")).toBe(true);
		expect(isParameterName("id")).toBe(false);
		expect(isFunctionName("raise-gas")).toBe(true);
		expect(isFunctionName("raise")).toBe(false);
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
		const code = generateCode(wire);
		expect(code).toContain(
			"def add_gas(net: Network, mw: float = 10.0) -> Network:",
		);
		expect(code).toContain(
			'head_start_output = run_function(add_gas, load_output, mw=10.0, id="head-start")',
		);
		expect(nodes.nodes.map((node) => node.step_key)).toContain(
			"top-up-loop/1/top-up/add-gas-change",
		);
		expect(plan.status).toBe("succeeded");
	});
});
