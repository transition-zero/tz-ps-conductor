import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { type AttributeKind, checkConstraint, checkDerived } from "./check";

interface Case {
	text: string;
	shape?: { components: boolean; time: boolean };
	refusal?: { position: number; end: number; message: string };
}

const CHECKS: {
	framework: string;
	attributes: Record<
		string,
		{ kind: AttributeKind; over_time: boolean; references?: string }
	>;
	cases: Case[];
	derived: Case[];
	measures: Record<string, { over_time: boolean; component_types?: string[] }>;
} = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "../../../contracts/grammar/cases.json"),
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

function findMeasure(name: string) {
	const facts = CHECKS.measures[name];
	return facts === undefined
		? undefined
		: { overTime: facts.over_time, componentTypes: facts.component_types };
}

test.each(CHECKS.cases.map((one) => [one.text, one] as const))(
	"the shared check case %j gets its shape or its refusal",
	(_, one) => {
		// Act
		const outcome = checkConstraint(
			one.text,
			findAttribute,
			findMeasure,
			CHECKS.framework,
		);

		// Assert
		expect(outcome).toEqual(
			one.shape === undefined ? { refusal: one.refusal } : { shape: one.shape },
		);
	},
);

test.each(CHECKS.derived.map((one) => [one.text, one] as const))(
	"the shared derived check case %j gets its shape or its refusal",
	(_, one) => {
		// Act
		const outcome = checkDerived(
			one.text,
			findAttribute,
			findMeasure,
			CHECKS.framework,
		);

		// Assert
		expect(outcome).toEqual(
			one.shape === undefined ? { refusal: one.refusal } : { shape: one.shape },
		);
	},
);

test("a derived value that calls a measure the framework does not describe is refused naming the framework", () => {
	// Act
	const outcome = checkDerived(
		"supply()",
		findAttribute,
		() => undefined,
		"Calliope",
	);

	// Assert
	expect(outcome).toEqual({
		refusal: {
			position: 0,
			end: 8,
			message: "`supply` is not a function or a measure of a Calliope network.",
		},
	});
});

test("a constraint refuses as a result a measure the framework describes", () => {
	// Act
	const outcome = checkConstraint(
		"sum(heat_output(Generator)) <= 1",
		findAttribute,
		(name) => (name === "heat_output" ? { overTime: true } : undefined),
		"Heat",
	);

	// Assert
	expect(outcome).toEqual({
		refusal: {
			position: 4,
			end: 26,
			message: "`heat_output` is a result, which a constraint can't use.",
		},
	});
});
