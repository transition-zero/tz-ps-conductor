import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";

const frontend = join(import.meta.dirname, "..");
const biome = join(frontend, "node_modules/.bin/biome");

const RESTYLED = [
	`import { Button } from "@base-ui/react/button";`,
	`import { SunIcon } from "lucide-react";`,
	`export const Fixture = () => (`,
	`\t<Button className="rounded-[3px] bg-stone-100 px-9">`,
	`\t\t<SunIcon />`,
	`\t</Button>`,
	`);`,
].join("\n");

const roots: string[] = [];

// The fixture tree carries the project's biome.json and stylesheet, so a rule reads
// the same theme as it does in `make lint`.
function lint(file: string, content: string): string[] {
	const root = mkdtempSync(join(tmpdir(), "biome-"));
	roots.push(root);
	for (const path of ["biome.json", "src/ui-toolkit/styles.css"]) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(frontend, path), join(root, path));
	}
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), content);
	const { stdout, stderr } = spawnSync(
		biome,
		["lint", "--reporter=json", "--max-diagnostics=none", file],
		{ cwd: root, encoding: "utf8" },
	);
	if (stdout === "") {
		throw new Error(stderr);
	}
	const report = JSON.parse(stdout) as {
		diagnostics: { category: string }[];
	};
	return [
		...new Set(report.diagnostics.map(({ category }) => category)),
	].sort();
}

afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a feature importing the primitives and restyling a component fails", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(file, RESTYLED);

	// Assert
	expect(categories).toEqual([
		"lint/nursery/noTailwindArbitraryValue",
		"lint/nursery/noTailwindRawColors",
		"lint/nursery/noTailwindRestyledComponents",
		"lint/style/noRestrictedImports",
	]);
});

test("the same file in the toolkit, with its icon from the barrel, passes", () => {
	// Arrange
	const file = "src/ui-toolkit/components/fixture.tsx";

	// Act
	const categories = lint(
		file,
		RESTYLED.replace('"lucide-react"', '"@transitionzero/ui/icons"'),
	);

	// Assert
	expect(categories).toEqual([]);
});

test("the same file in the old ui fails only on Lucide", () => {
	// Arrange
	const file = "src/ui/components/fixture.tsx";

	// Act
	const categories = lint(file, RESTYLED);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("a feature importing Lucide directly fails", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { SunIcon } from "lucide-react";\nexport const Fixture = () => <SunIcon />;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("a feature importing Lucide through the toolkit's icons passes", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { BusGlyph, SunIcon } from "@transitionzero/ui/icons";\nexport const Fixture = () => [<SunIcon key="sun" />, <BusGlyph key="bus" />];`,
	);

	// Assert
	expect(categories).toEqual([]);
});

const LUCIDE = `import { SunIcon } from "lucide-react";\nexport const Fixture = () => <SunIcon />;`;

test("a toolkit component importing Lucide directly fails", () => {
	// Arrange
	const file = "src/ui-toolkit/components/fixture.tsx";

	// Act
	const categories = lint(file, LUCIDE);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("the toolkit's icons import Lucide", () => {
	// Arrange
	const file = "src/ui-toolkit/icons/fixture.tsx";

	// Act
	const categories = lint(file, LUCIDE);

	// Assert
	expect(categories).toEqual([]);
});

test("a toolkit component importing the icon barrel passes", () => {
	// Arrange
	const file = "src/ui-toolkit/components/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { SunIcon } from "@transitionzero/ui/icons";\nexport const Fixture = () => <SunIcon />;`,
	);

	// Assert
	expect(categories).toEqual([]);
});
