import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const manifest = JSON.parse(
	readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
) as Record<"dependencies" | "devDependencies", Record<string, string>>;

test.each(
	Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }),
)("%s is a caret range capped at its major", (_, range) => {
	expect(range).toMatch(/^\^\d+\.\d+\.\d+$|^file:/);
});
