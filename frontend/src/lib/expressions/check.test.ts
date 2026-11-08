import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { type AttributeKind, checkConstraint } from "./check";

interface Case {
	text: string;
	shape?: { components: boolean; time: boolean };
	refusal?: { position: number; end: number; message: string };
}

const CHECKS: {
	attributes: Record<
		string,
		{ kind: AttributeKind; over_time: boolean; references?: string }
	>;
	cases: Case[];
} = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "../../../../contracts/grammar/cases.json"),
		"utf8",
	),
).checks;

function findAttribute(type: string, attribute: string) {
	const facts = CHECKS.attributes[`${type}.${attribute}`];
	return facts === undefined
		? undefined
		: {
				kind: facts.kind,
				overTime: facts.over_time,
				references: facts.references,
			};
}

test.each(CHECKS.cases.map((one) => [one.text, one] as const))(
	"the shared check case %j gets its shape or its refusal",
	(_, one) => {
		// Act
		const outcome = checkConstraint(one.text, findAttribute);

		// Assert
		expect(outcome).toEqual(
			one.shape === undefined ? { refusal: one.refusal } : { shape: one.shape },
		);
	},
);
