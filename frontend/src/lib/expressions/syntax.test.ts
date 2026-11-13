import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { syntaxRefusal } from "./syntax";

interface Case {
	text: string;
	valid?: boolean;
	refusal?: { position: number; end: number; message: string };
}

const SHARED: { constraints: Case[]; derived: Case[] } = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "../../../../contracts/grammar/cases.json"),
		"utf8",
	),
);

test.each(SHARED.constraints.map((one) => [one.text, one] as const))(
	"the shared case %j gets its verdict, range and message",
	(_, one) => {
		// Act
		const refusal = syntaxRefusal(one.text);

		// Assert
		expect(refusal).toEqual(one.valid ? undefined : one.refusal);
	},
);

test.each(SHARED.derived.map((one) => [one.text, one] as const))(
	"the shared derived case %j gets its verdict, range and message",
	(_, one) => {
		// Act
		const refusal = syntaxRefusal(one.text, "derived");

		// Assert
		expect(refusal).toEqual(one.valid ? undefined : one.refusal);
	},
);

test("a refusal does not depend on what was parsed before", () => {
	// Arrange
	expect(
		syntaxRefusal(
			'sum(Link[c="a", b="V"].p_nom) == 0.95 * sum(Link[c="b", b="V b"',
		),
	).toBeDefined();

	// Act
	const refusal = syntaxRefusal("sum(TechNode[techs=ccgt, nodes in (A, B)");

	// Assert
	expect(refusal?.message).toBe("Expected `,` or `]`, but found the end.");
});
