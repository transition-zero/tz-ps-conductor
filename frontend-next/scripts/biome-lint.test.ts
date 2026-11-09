import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";

const frontend = join(import.meta.dirname, "..");
const biome = join(frontend, "node_modules/.bin/biome");

const RESTYLED = [
	`import { Button } from "@base-ui/react/button";`,
	`export const Fixture = () => (`,
	`\t<Button className="rounded-[3px] bg-stone-100 px-9">Save</Button>`,
	`);`,
].join("\n");

const LUCIDE = [
	`import { SunIcon } from "lucide-react";`,
	`export const Fixture = () => <SunIcon />;`,
].join("\n");

const roots: string[] = [];

// The fixture tree carries the project's biome.json and stylesheet, so a rule reads
// the same theme as it does in `make lint`.
function lint(file: string, content: string): string[] {
	const root = mkdtempSync(join(tmpdir(), "biome-"));
	roots.push(root);
	for (const path of ["biome.json", "src/styles.css"]) {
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

test("a feature with a raw colour and an arbitrary value fails", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(file, RESTYLED);

	// Assert
	expect(categories).toEqual([
		"lint/nursery/noTailwindArbitraryValue",
		"lint/nursery/noTailwindRawColors",
		"lint/nursery/noTailwindRestyledComponents",
	]);
});

test("the same file in src/ui passes", () => {
	// Arrange
	const file = "src/ui/fixture.tsx";

	// Act
	const categories = lint(file, RESTYLED);

	// Assert
	expect(categories).toEqual([]);
});

test("a Lucide icon in a feature passes", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(file, LUCIDE);

	// Assert
	expect(categories).toEqual([]);
});

test("src/ui importing a route fails", () => {
	// Arrange
	const file = "src/ui/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { Route } from "@/routes/__root";\nexport const Fixture = Route;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("the same file in src/components fails", () => {
	// Arrange
	const file = "src/components/fixture.tsx";

	// Act
	const categories = lint(file, RESTYLED);

	// Assert
	expect(categories).toEqual([
		"lint/nursery/noTailwindArbitraryValue",
		"lint/nursery/noTailwindRawColors",
		"lint/nursery/noTailwindRestyledComponents",
	]);
});

test("src/ui importing @/lib/utils passes", () => {
	// Arrange
	const file = "src/ui/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { cn } from "@/lib/utils";\nexport const Fixture = cn;`,
	);

	// Assert
	expect(categories).toEqual([]);
});

test("src/ui importing the rest of src/lib fails", () => {
	// Arrange
	const file = "src/ui/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { format } from "@/lib/format";\nexport const Fixture = format;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("importing cn from the package fails", () => {
	// Arrange
	const file = "src/features/projects/fixture.tsx";

	// Act
	const categories = lint(
		file,
		`import { cn } from "cn";\nexport const Fixture = cn;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});
