import { describe, expect, it } from "vitest";
import {
	buildColumn,
	flattenColumn,
	readWireType,
} from "@/features/workflows/layout";
import { DEMO_STEPS } from "@/test/demo/steps";
import { RAISE_GAS, YEARLY_BUILD } from "@/test/demo/workflows";

describe("buildColumn", () => {
	it("lays a loop out as a frame whose body reads what flows into it", () => {
		const column = buildColumn(RAISE_GAS, DEMO_STEPS);
		expect(column.map((item) => [item.kind, item.id])).toEqual([
			["step", "load"],
			["loop_until", "raise-loop"],
			["step", "save"],
		]);
		const loop = column[1];
		if (loop?.kind !== "loop_until") throw new Error("no loop");
		const [solve, raise] = loop.blocks[0]?.items ?? [];
		expect(raise && readWireType(raise)).toBe("network");
		expect(solve && readWireType(solve)).toBe("network");
		expect(solve?.gives.kind).toBe("model");
		expect(raise?.loops).toEqual(["raise-loop"]);
	});

	it("puts what is above a node, and its loops, in its scope", () => {
		const items = flattenColumn(buildColumn(YEARLY_BUILD, DEMO_STEPS));
		const carry = items.find((item) => item.id === "carry");
		expect(carry?.scope.outputs.map((output) => output.id)).toEqual([
			"load",
			"list-years",
			"slice",
			"cap-gas",
			"solve",
		]);
		expect(carry?.scope.loops).toEqual([{ id: "years", kind: "for_each" }]);
		const total = items.find((item) => item.id === "total");
		expect(total?.scope.outputs.map((output) => output.id)).toContain("years");
	});

	it("colours the wire into a step that names its input by what it reads", () => {
		const items = flattenColumn(buildColumn(YEARLY_BUILD, DEMO_STEPS));
		const load = items.find((item) => item.id === "load");
		expect(load && readWireType(load)).toBe("ref");
	});
});
