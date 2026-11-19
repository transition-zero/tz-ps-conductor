import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import { expect, test } from "vitest";
import { workflowStepDescription } from "#/test/fixtures";
import { listWorkflowGaps } from "./workflow-gaps";

const SOLVE = workflowStepDescription("workflow.solve", {
	label: "Solve",
	parameters: [
		{
			name: "net",
			type: { kind: "network", is_optional: false },
			is_required: true,
			is_keyword_only: false,
		},
		{
			name: "method",
			type: { kind: "string", is_optional: false },
			is_required: true,
			is_keyword_only: true,
		},
	],
});

const DESCRIPTIONS: Record<string, WorkflowStepDescription> = {
	"workflow.solve": SOLVE,
};

function form(steps: WorkflowForm["steps"]): WorkflowForm {
	return { name: "raise-gas", variables: [], steps };
}

function solve(id: string, fields: object = {}) {
	return { kind: "step" as const, id, step: "workflow.solve", ...fields };
}

test("a step that gives no argument needs each required one", () => {
	const gaps = listWorkflowGaps(form([solve("solve")]), DESCRIPTIONS);

	expect(gaps).toEqual([
		{ stepId: "solve", parameter: "net" },
		{ stepId: "solve", parameter: "method" },
	]);
});

test("the step after another takes its input from the step above it", () => {
	const steps = [
		solve("first", { input: { $var: "base" }, keywords: { method: "plan" } }),
		solve("second", { keywords: { method: "plan" } }),
	];

	expect(listWorkflowGaps(form(steps), DESCRIPTIONS)).toEqual([]);
});

test("the first step of a loop takes its input from the pass before", () => {
	const steps = [
		solve("first", { input: { $var: "base" }, keywords: { method: "plan" } }),
		{
			kind: "loop_until" as const,
			id: "loop",
			max_passes: 10,
			on_limit: "stop" as const,
			body: [solve("inside", { keywords: { method: "plan" } })],
		},
	];

	expect(listWorkflowGaps(form(steps), DESCRIPTIONS)).toEqual([]);
});

test("a keyword the modeller cleared is a gap again", () => {
	const steps = [
		solve("solve", { input: { $var: "base" }, keywords: { method: null } }),
	];

	expect(listWorkflowGaps(form(steps), DESCRIPTIONS)).toEqual([
		{ stepId: "solve", parameter: "method" },
	]);
});

test("a step this server does not describe holds no gap", () => {
	const steps = [{ kind: "step" as const, id: "gone", step: "workflow.gone" }];

	expect(listWorkflowGaps(form(steps), DESCRIPTIONS)).toEqual([]);
});
