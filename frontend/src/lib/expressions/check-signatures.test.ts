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
				hours: { ...table.functions.hours, arguments: ["value"] },
			},
		},
	};
});

test("changing a function's arguments in the table changes its arity refusal", () => {
	// Act
	const outcome = checkConstraint("hours() >= 1", () => undefined);

	// Assert
	expect(outcome).toEqual({
		refusal: { position: 0, end: 7, message: "`hours` takes one value." },
	});
});
