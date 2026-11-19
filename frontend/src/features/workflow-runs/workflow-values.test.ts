import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { expect, test } from "vitest";
import { formatWorkflowValue } from "./workflow-values";

const WIND = { $output: "wind-mw", attributes: [] };

test.each<[string, WorkflowValue, string]>([
	["a string", "continue", '"continue"'],
	["a number", 20, "20"],
	["a bool", true, "true"],
	["null", null, "null"],
	["an array", [1, "a"], '[1, "a"]'],
	[
		"a model",
		{ component_type: "Generator", name: "gas" },
		'{component_type: "Generator", name: "gas"}',
	],
	["a variable", { $var: "base" }, "base"],
	[
		"an output's field",
		{ $output: "solve", attributes: ["is_feasible"] },
		"solve.is_feasible",
	],
	["an output", { $output: "load", attributes: [] }, "load"],
	["the loop input", { $loop_input: {} }, "loop input"],
	["the loop item", { $loop_item: {} }, "loop item"],
	["a set", { $set: 5 }, "= 5"],
	["an add", { $add: { $var: "step_mw" } }, "+ step_mw"],
	["a scale", { $scale: 1.1 }, "× 1.1"],
	[
		"a comparison",
		{
			$compare: {
				left: { $output: "solve", attributes: ["objective"] },
				operator: "<",
				right: { $var: "budget" },
			},
		},
		"solve.objective < budget",
	],
	[
		"conditions joined, an inner join in brackets",
		{
			$all: [
				{ $output: "solve", attributes: ["is_feasible"] },
				{
					$any: [
						{ $var: "is_forced" },
						{ $not: { $output: "check", attributes: ["is_short"] } },
					],
				},
			],
		},
		"solve.is_feasible and (is_forced or not check.is_short)",
	],
	["the pass number", { $pass_number: {} }, "pass number"],
	[
		"the pass before",
		{ $previous: { $output: "solve", attributes: ["objective"] } },
		"previous(solve.objective)",
	],
	[
		"the relative change from the pass before",
		{
			$divide: [
				{ $abs: { $subtract: [WIND, { $previous: WIND }] } },
				{ $previous: WIND },
			],
		},
		"abs(wind-mw - previous(wind-mw)) / previous(wind-mw)",
	],
	[
		"arithmetic that binds less tightly, in brackets",
		{
			$divide: [
				{ $subtract: [WIND, 1] },
				{ $divide: [{ $var: "a" }, { $subtract: [2, { $var: "b" }] }] },
			],
		},
		"(wind-mw - 1) / (a / (2 - b))",
	],
	[
		"a run of one operator, with no brackets",
		{ $subtract: [{ $subtract: [WIND, 1] }, { $pass_number: {} }] },
		"wind-mw - 1 - pass number",
	],
])("%s reads as a modeller writes it", (_name, value, text) => {
	// Arrange
	const given = value;

	// Act
	const shown = formatWorkflowValue(given);

	// Assert
	expect(shown).toBe(text);
});
