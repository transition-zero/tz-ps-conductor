import { describe, expect, it } from "vitest";
import {
	readRefusalSpan,
	readRefusedParameter,
} from "@/features/workflows/refusals";

describe("refusals", () => {
	it("reads the parameter a missing-argument refusal quotes", () => {
		expect(
			readRefusedParameter({
				message: "step 'load': missing a required argument: 'version'",
				location: "steps.0",
				step_id: "load",
				parameter: null,
			}),
		).toBe("version");
	});

	it("marks the word at the position the server gives", () => {
		expect(
			readRefusalSpan(
				"step 'calc', argument 'expression', holds 'sum(Generatr.p)', which is refused on PyPSA at position 4: PyPSA has no component type `Generatr`.",
				"sum(Generatr.p)",
			),
		).toEqual({ start: 4, end: 12 });
		expect(
			readRefusalSpan("at position 19: Expected", "sum(Generator.p_nom"),
		).toEqual({
			start: 19,
			end: 19,
		});
	});
});
