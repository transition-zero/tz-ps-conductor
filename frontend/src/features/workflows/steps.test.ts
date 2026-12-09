import { describe, expect, it } from "vitest";
import { filterSteps } from "@/features/workflows/steps";
import { DEMO_STEPS } from "@/test/demo/steps";

const SOLVE = DEMO_STEPS.find((step) => step.name === "workflow.solve");

describe("filterSteps", () => {
	it("offers after a solve the steps that take its network, read through .network", () => {
		const groups = filterSteps(DEMO_STEPS, "", SOLVE?.output);
		const all = groups.flatMap((group) => group.steps);
		expect(all.find((match) => match.step.name === "workflow.save")?.via).toBe(
			"network",
		);
		expect(all.some((match) => match.step.name === "workflow.load")).toBe(
			false,
		);
	});

	it("searches labels and groups, Other last", () => {
		const groups = filterSteps(
			[
				...DEMO_STEPS,
				{
					...DEMO_STEPS[0],
					name: "x.y",
					label: "Load more",
					group: null,
				} as (typeof DEMO_STEPS)[number],
			],
			"load",
			undefined,
		);
		expect(groups.map((group) => group.name)).toEqual(["Storage", "Other"]);
	});
});
