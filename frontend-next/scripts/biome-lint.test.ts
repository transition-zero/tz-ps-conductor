import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";

const frontend = join(import.meta.dirname, "..");
const biome = join(frontend, "node_modules/.bin/biome");

const RAW = [
	`import { Button } from "@base-ui/react/button";`,
	`export const Fixture = () => (`,
	`\t<Button className="rounded-[3px] bg-stone-100 px-9">Save</Button>`,
	`);`,
].join("\n");

const roots: string[] = [];

// The fixture tree carries the project's biome.json and stylesheet, so a rule reads
// the same theme as it does in `make lint`.
function lint(file: string, content: string): string[] {
	const root = mkdtempSync(join(tmpdir(), "biome-"));
	roots.push(root);
	for (const path of [
		"biome.json",
		"src/styles.css",
		"lint/no-use-client.grit",
	]) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(frontend, path), join(root, path));
	}
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), content);
	const { stdout, stderr, error } = spawnSync(
		biome,
		["lint", "--reporter=json", "--max-diagnostics=none", file],
		{ cwd: root, encoding: "utf8" },
	);
	if (!stdout) {
		throw error ?? new Error(stderr);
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

test.each(["src/features/projects", "src/components"])(
	"a raw colour and an arbitrary value in %s fail",
	(dir) => {
		// Arrange
		const file = `${dir}/fixture.tsx`;

		// Act
		const categories = lint(file, RAW);

		// Assert
		expect(categories).toEqual([
			"lint/nursery/noTailwindArbitraryValue",
			"lint/nursery/noTailwindRawColors",
		]);
	},
);

test("the same file in src/ui passes", () => {
	// Arrange
	const file = "src/ui/fixture.tsx";

	// Act
	const categories = lint(file, RAW);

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

test.each([
	["src/ui", "@tz-ps-composer/sdk/client"],
	["src/components", "@tz-ps-composer/sdk/client"],
	["src/hooks", "@/ui/button"],
])("%s importing %s fails", (dir, path) => {
	// Arrange
	const file = `${dir}/fixture.tsx`;

	// Act
	const categories = lint(
		file,
		`import { x } from "${path}";\nexport const Fixture = x;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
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

const LUCIDE = `import { MapIcon } from "lucide-react";\nexport const Fixture = MapIcon;`;

test.each([
	"src/features/x.tsx",
	"src/features/x.test.tsx",
	"src/ui/button.tsx",
	"src/components/x.tsx",
	"src/hooks/x.test.ts",
	"src/lib/x.ts",
	"src/routes/x.tsx",
])("importing lucide-react in %s fails", (file) => {
	// Act
	const categories = lint(file, LUCIDE);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test("importing lucide-react in src/ui/icons.tsx passes", () => {
	// Act
	const categories = lint("src/ui/icons.tsx", LUCIDE);

	// Assert
	expect(categories).toEqual([]);
});

test.each(["msw", "@faker-js/faker"])(
	"importing %s outside a test fails",
	(path) => {
		// Act
		const categories = lint(
			"src/features/x.tsx",
			`import { x } from "${path}";\nexport const Fixture = x;`,
		);

		// Assert
		expect(categories).toEqual(["lint/style/noRestrictedImports"]);
	},
);

test("src/test importing msw passes", () => {
	// Act
	const categories = lint(
		"src/test/server.ts",
		`import { setupServer } from "msw/node";\nexport const server = setupServer();`,
	);

	// Assert
	expect(categories).toEqual([]);
});

test.each(["use client", "use server"])(
	'a "%s" directive fails',
	(directive) => {
		// Act
		const categories = lint(
			"src/ui/fixture.tsx",
			`"${directive}";\nexport const Fixture = 1;`,
		);

		// Assert
		expect(categories).toEqual(["plugin"]);
	},
);

test('"use client" as a string passes', () => {
	// Act
	const categories = lint(
		"src/ui/fixture.tsx",
		`export const Fixture = "use client";`,
	);

	// Assert
	expect(categories).toEqual([]);
});
