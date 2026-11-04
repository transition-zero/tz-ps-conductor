import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { BETA_FEATURES, type BetaFeature } from "./beta-mode";

// A name stays here until the change that builds its first part gates it; the test then
// fails until the name leaves this list.
const NOT_GATED_YET: readonly BetaFeature[] = ["workflows"];

const SOURCE_ROOT = resolve(import.meta.dirname, "../..");
const NOT_APP_CODE = /(\.test\.tsx?$)|(^test\/)|(^sdk\/generated\/)/;

function readAppSources(): string[] {
	return readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })
		.filter((path) => /\.tsx?$/.test(path) && !NOT_APP_CODE.test(path))
		.map((path) => readFileSync(join(SOURCE_ROOT, path), "utf8"));
}

function hasGate(sources: string[], feature: BetaFeature): boolean {
	const gate = new RegExp(
		`\\b(?:isBetaOn|useIsBetaOn)\\(\\s*["']${feature}["']`,
	);
	return sources.some((source) => gate.test(source));
}

test("every name in BETA_FEATURES has a gate, and a name not gated yet has none", () => {
	// Arrange
	const sources = readAppSources();

	// Act
	const gated = BETA_FEATURES.filter((feature) => hasGate(sources, feature));

	// Assert
	expect(gated).toEqual(
		BETA_FEATURES.filter((feature) => !NOT_GATED_YET.includes(feature)),
	);
});
