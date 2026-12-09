import { expect, test, vi } from "vitest";
import { checkConstraint } from "./check";

vi.mock("./generated/functions.json", async (importOriginal) => {
	const table =
		await importOriginal<typeof import("./generated/functions.json")>();
	return {
		default: {
			...table,
			functions: {
				...table.functions,
				total_timestep_weight: {
					...table.functions.total_timestep_weight,
					arguments: ["value"],
				},
			},
		},
	};
});

test("changing a function's arguments in the table changes its arity refusal", () => {
	// Act
	const outcome = checkConstraint(
		"total_timestep_weight() >= 1",
		() => undefined,
		() => undefined,
		"PyPSA",
	);

	// Assert
	expect(outcome).toEqual({
		refusal: {
			position: 0,
			end: 23,
			message: "`total_timestep_weight` takes one value.",
		},
	});
});
