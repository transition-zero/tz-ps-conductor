import { describe, expect, it } from "vitest";
import { toWorkflowName, WORKFLOW_NAME } from "@/features/workflows/names";

describe("toWorkflowName", () => {
	it("turns what a modeller types into a name the server takes", () => {
		// Act
		const name = toWorkflowName("Raise gas_until Feasible");

		// Assert
		expect(name).toBe("raise-gas-until-feasible");
		expect(WORKFLOW_NAME.test(name)).toBe(true);
	});
});
