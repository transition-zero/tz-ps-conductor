import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const manifest = JSON.parse(
	readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
) as Record<"dependencies" | "devDependencies", Record<string, string>>;

// The charting library pins exact D3 versions, and a newer D3 module beside them crashes
// a zoomable chart, so it moves only by hand with its D3 tree checked; d3-hierarchy, which
// the treemap imports directly, stays at the library's version. @dnd-kit/react is
// pre-1.0, and the epic that chose it (#2578, decision 5) pinned it exactly; @dnd-kit/dom
// is the same release, which its accessibility options are imported from. jsdom is held
// at 31.0.1 because from 31.1.0 the visualisation tests take three times as long, and 26
// of them pass the wait that src/test/setup.ts sets.
const EXACT = new Set([
	"@tanstack/charts",
	"d3-hierarchy",
	"@dnd-kit/react",
	"@dnd-kit/dom",
	"jsdom",
]);

const dependencies = Object.entries({
	...manifest.dependencies,
	...manifest.devDependencies,
});

test.each(dependencies.filter(([name]) => !EXACT.has(name)))(
	"%s is a caret range capped at its major",
	(_, range) => {
		expect(range).toMatch(/^\^\d+\.\d+\.\d+$|^file:/);
	},
);

test.each(dependencies.filter(([name]) => EXACT.has(name)))(
	"%s is pinned to one version",
	(_, range) => {
		expect(range).toMatch(/^\d+\.\d+\.\d+$/);
	},
);

test("@dnd-kit/dom is pinned to the release @dnd-kit/react is", () => {
	expect(manifest.dependencies["@dnd-kit/dom"]).toBe(
		manifest.dependencies["@dnd-kit/react"],
	);
});

test("d3-hierarchy is pinned to the release @tanstack/charts depends on", () => {
	const charts = JSON.parse(
		readFileSync(
			join(
				import.meta.dirname,
				"../node_modules/@tanstack/charts/package.json",
			),
			"utf8",
		),
	) as { dependencies: Record<string, string> };

	expect(manifest.dependencies["d3-hierarchy"]).toBe(
		charts.dependencies["d3-hierarchy"],
	);
});
