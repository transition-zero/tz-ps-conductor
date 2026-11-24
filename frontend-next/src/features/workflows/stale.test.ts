import { describe, expect, it } from "vitest";
import { removeNode, setArgument } from "@/features/workflows/form";
import { findStaleSteps } from "@/features/workflows/stale";
import { RAISE_GAS } from "@/test/demo/workflows";

describe("findStaleSteps", () => {
	it("finds nothing when the draft is the form that ran", () => {
		expect(findStaleSteps(RAISE_GAS, RAISE_GAS).size).toBe(0);
	});

	it("marks the edited step and everything after it, naming the edit", () => {
		const draft = setArgument(
			RAISE_GAS,
			"raise",
			"p_nom",
			{ $add: 200 },
			false,
		);
		const stale = findStaleSteps(draft, RAISE_GAS);
		expect([...stale.keys()]).toEqual(["raise", "solve", "save"]);
		expect(stale.get("save")).toBe("raise");
		expect(stale.has("load")).toBe(false);
	});

	it("marks a loop out of date when its own header changes", () => {
		const draft = {
			...RAISE_GAS,
			steps: RAISE_GAS.steps.map((node) =>
				node.kind === "loop_until" ? { ...node, max_passes: 3 } : node,
			),
		};
		expect(findStaleSteps(draft, RAISE_GAS).get("raise")).toBe("raise-loop");
	});

	it("marks what follows a removed step", () => {
		const stale = findStaleSteps(removeNode(RAISE_GAS, "raise"), RAISE_GAS);
		expect(stale.get("solve")).toBe("raise");
		expect(stale.has("load")).toBe(false);
	});
});
