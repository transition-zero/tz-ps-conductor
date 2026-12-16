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
		{
			kind: AttributeKind;
			over_time: boolean;
			references?: string;
			paired_input?: string;
		}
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
				pairedInput: facts.paired_input,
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
	// Arrange
	const findCalliopeMeasure = (name: string) =>
		name === "supply" ? { overTime: true } : undefined;

	// Act
	const declared = checkDerived(
		"supply()",
		findAttribute,
		findCalliopeMeasure,
		"Calliope",
	);
	const undeclared = checkDerived(
		"revenue()",
		findAttribute,
		findCalliopeMeasure,
		"Calliope",
	);

	// Assert
	expect([declared, undeclared]).toEqual([
		{ shape: { components: true, time: true } },
		{
			refusal: {
				position: 0,
				end: 9,
				message:
					"`revenue` is not a function or a measure of a Calliope network.",
			},
		},
	]);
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

test("a power built-in times an energy measure is left to the server, which reads the built-in's formula", () => {
	// Act
	const outcome = checkDerived(
		"power_trace() * heat_output()",
		findAttribute,
		(name) =>
			({
				power_trace: { overTime: true, isBuiltIn: true },
				heat_output: { overTime: true },
			})[name],
		"Heat",
	);

	// Assert
	expect(outcome).toEqual({ shape: { components: true, time: true } });
});

test("a measure named for an inherited property is read as the framework's measure", () => {
	// Arrange
	const findConstructor = (name: string) =>
		name === "constructor" ? { overTime: false } : undefined;

	// Act
	const derived = checkDerived(
		"constructor()",
		findAttribute,
		findConstructor,
		"Heat",
	);
	const constraint = checkConstraint(
		"constructor() >= 1",
		findAttribute,
		findConstructor,
		"Heat",
	);

	// Assert
	expect([derived, constraint]).toEqual([
		{ shape: { components: true, time: false } },
		{
			refusal: {
				position: 0,
				end: 13,
				message: "`constructor` is a result, which a constraint can't use.",
			},
		},
	]);
});

test("the framework name in a refusal is written as it is spelt", () => {
	// Act
	const outcome = checkDerived(
		"heat_output()",
		findAttribute,
		() => undefined,
		"Heat $& Power",
	);

	// Assert
	expect(outcome).toEqual({
		refusal: {
			position: 0,
			end: 13,
			message:
				"`heat_output` is not a function or a measure of a Heat $& Power network.",
		},
	});
});
