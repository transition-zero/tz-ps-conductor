import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { checkConstraint } from "./check";
import { LANGUAGE_FUNCTIONS } from "./completion";
import { FUNCTION_TABLE } from "./functions";

const SHARED = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "../../../contracts/grammar/functions.json"),
		"utf8",
	),
);

test("the table the client reads is the shared one", () => {
	// Assert
	expect(FUNCTION_TABLE).toEqual(SHARED);
});

test("completion offers each function the table names, in its order", () => {
	// Assert
	expect(LANGUAGE_FUNCTIONS).toEqual([
		"sum",
		"mean",
		"min",
		"max",
		"count",
		"abs",
		"where",
		"total_timestep_weight",
		"objective",
	]);
});

test.each(
	Object.keys(SHARED.functions).filter(
		(name) => !["where", "total_timestep_weight", "objective"].includes(name),
	),
)("a call of %s with two arguments is refused as taking one value", (name) => {
	// Act
	const outcome = checkConstraint(
		`${name}(A.x, A.y) >= 1`,
		() => undefined,
		() => undefined,
		"PyPSA",
	);

	// Assert
	expect(outcome).toEqual({
		refusal: {
			position: 0,
			end: `${name}(A.x, A.y)`.length,
			message: `\`${name}\` takes one value.`,
		},
	});
});
