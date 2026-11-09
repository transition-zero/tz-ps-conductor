import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { highlight, type Span } from "./highlight";

interface Case {
	text: string;
}

const SHARED: { constraints: Case[]; derived: Case[] } = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "../../../../contracts/grammar/cases.json"),
		"utf8",
	),
);

const coloured = (spans: Span[]) =>
	spans
		.filter(({ kind }) => kind !== undefined)
		.map(({ text, kind }) => [kind, text]);

test("a constraint's type, function, attribute, value and keyword each get their class", () => {
	// Arrange
	const text = 'sum(Generator[carrier="onwind"].p) >= 0.3 * sum(Load.p_set)';

	// Act
	const spans = highlight(text);

	// Assert
	expect(coloured(spans)).toEqual([
		["function", "sum"],
		["type", "Generator"],
		["attribute", "carrier"],
		["value", '"onwind"'],
		["attribute", "p"],
		["value", "0.3"],
		["function", "sum"],
		["type", "Load"],
		["attribute", "p_set"],
	]);
});

test("a derived value's keywords, filter lists and over= dimension are classed", () => {
	// Arrange
	const text =
		'mean(where(Bus.marginal_price < 0 and Bus[name in ("a", "b")].x > 1, Bus.marginal_price), over=time)';

	// Act
	const spans = highlight(text);

	// Assert
	expect(coloured(spans)).toEqual([
		["function", "mean"],
		["function", "where"],
		["type", "Bus"],
		["attribute", "marginal_price"],
		["value", "0"],
		["keyword", "and"],
		["type", "Bus"],
		["attribute", "name"],
		["keyword", "in"],
		["value", '"a"'],
		["value", '"b"'],
		["attribute", "x"],
		["value", "1"],
		["type", "Bus"],
		["attribute", "marginal_price"],
		["keyword", "over"],
		["attribute", "time"],
	]);
});

test("a keyword used as a name or a value is not coloured as a keyword", () => {
	// Arrange
	const text = "Generator[carrier = and].in >= 1";

	// Act
	const spans = highlight(text);

	// Assert
	expect(coloured(spans)).toEqual([
		["type", "Generator"],
		["attribute", "carrier"],
		["value", "and"],
		["attribute", "in"],
		["value", "1"],
	]);
});

test("text that does not parse yet still gets the classes it can", () => {
	// Arrange
	const text = "sum(Generator.";

	// Act
	const spans = highlight(text);

	// Assert
	expect(coloured(spans).slice(0, 2)).toEqual([
		["function", "sum"],
		["type", "Generator"],
	]);
});

test("a character outside the Basic Multilingual Plane stays whole in its span", () => {
	// Arrange
	const text = 'Generator[name="𝒳 café"].p >= 1';

	// Act
	const spans = highlight(text);

	// Assert
	expect(coloured(spans)).toEqual([
		["type", "Generator"],
		["attribute", "name"],
		["value", '"𝒳 café"'],
		["attribute", "p"],
		["value", "1"],
	]);
});

test.each([
	...SHARED.constraints.map(({ text }) => [text]),
	...SHARED.derived.map(({ text }) => [text]),
])("the shared case %j reads back as the text it was given", (text) => {
	// Act
	const spans = highlight(text);

	// Assert
	expect(spans.map(({ text: part }) => part).join("")).toBe(text);
});
