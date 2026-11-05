import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSync, Visitor, type VisitorObject } from "oxc-parser";
import { expect, test } from "vitest";
import { BETA_FEATURES, type BetaFeature } from "./beta-mode";

// A name stays here until the change that builds its first part gates it; the test then
// fails until the name leaves this list.
const NOT_GATED_YET: readonly BetaFeature[] = ["workflows"];

const GATES = new Set(["isBetaOn", "useIsBetaOn"]);
const SWITCH_READER = "useIsBetaModeOn";
const SWITCH_READER_FILES = [
	"features/beta/beta-mode.ts",
	"features/settings/settings-dialog.tsx",
];

const SOURCE_ROOT = resolve(import.meta.dirname, "../..");
const NOT_APP_CODE = /(\.test\.tsx?$)|(^test\/)|(^sdk\/generated\/)/;

interface Source {
	path: string;
	text: string;
}

test("every name in BETA_FEATURES has a gate, and a name not gated yet has none", () => {
	// Arrange
	const sources = readAppSources();

	// Act
	const gated = gatedFeatures(sources);

	// Assert
	expect(gated).toEqual(
		BETA_FEATURES.filter((feature) => !NOT_GATED_YET.includes(feature)),
	);
});

test.each(["isBetaOn", "useIsBetaOn"])(
	"a call of %s with a name gates that name",
	(gate) => {
		// Arrange
		const sources = [
			{
				path: "features/example.ts",
				text: `export const isShown = ${gate}("workflows");\n`,
			},
		];

		// Act
		const gated = gatedFeatures(sources);

		// Assert
		expect(gated).toEqual(["workflows"]);
	},
);

test("a gate named in a comment or a string is not a gate", () => {
	// Arrange
	const sources = [
		{
			path: "features/example.ts",
			text: `// isBetaOn("workflows")\nexport const example = 'useIsBetaOn("workflows")';\n`,
		},
	];

	// Act
	const gated = gatedFeatures(sources);

	// Assert
	expect(gated).toEqual([]);
});

test("only the Settings dialog reads beta mode with no feature name", () => {
	// Arrange
	const sources = readAppSources();

	// Act
	const readers = sources
		.filter((source) => hasIdentifier(source, SWITCH_READER))
		.map((source) => source.path)
		.sort();

	// Assert
	expect(readers).toEqual(SWITCH_READER_FILES);
});

function readAppSources(): Source[] {
	return readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })
		.filter((path) => /\.tsx?$/.test(path) && !NOT_APP_CODE.test(path))
		.map((path) => ({
			path,
			text: readFileSync(join(SOURCE_ROOT, path), "utf8"),
		}));
}

function gatedFeatures(sources: Source[]): BetaFeature[] {
	const named = new Set(sources.flatMap(gateNames));
	return BETA_FEATURES.filter((feature) => named.has(feature));
}

function gateNames(source: Source): string[] {
	const names: string[] = [];
	visit(source, {
		CallExpression({ callee, arguments: [first] }) {
			if (
				callee.type === "Identifier" &&
				GATES.has(callee.name) &&
				first?.type === "Literal"
			) {
				names.push(String(first.value));
			}
		},
	});
	return names;
}

function hasIdentifier(source: Source, name: string): boolean {
	let isFound = false;
	visit(source, {
		Identifier(identifier) {
			isFound ||= identifier.name === name;
		},
	});
	return isFound;
}

function visit(source: Source, visitor: VisitorObject) {
	const { program, errors } = parseSync(source.path, source.text);
	expect(errors, source.path).toEqual([]);
	new Visitor(visitor).visit(program);
}
