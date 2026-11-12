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
	`\t<Button className="rounded-[3px] bg-stone-100 px-9" />`,
	`);`,
].join("\n");

const roots: string[] = [];

// The fixture tree carries the project's biome.json, stylesheet and plugins, so a rule
// reads the same theme as it does in `make lint`.
function lint(file: string, content: string): string[] {
	const root = mkdtempSync(join(tmpdir(), "biome-"));
	roots.push(root);
	for (const path of ["biome.json", "src/styles.css", "lint"]) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(frontend, path), join(root, path), { recursive: true });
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
	"a raw colour in %s fails",
	(dir) => {
		// Arrange
		const file = `${dir}/fixture.tsx`;

		// Act
		const categories = lint(file, RAW);

		// Assert
		expect(categories).toEqual(["lint/nursery/noTailwindRawColors"]);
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
	expect(categories).toEqual(["plugin"]);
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
	"src/widgets/x.tsx",
	"e2e/x.spec.ts",
	"scripts/x.ts",
])("importing lucide-react in %s fails", (file) => {
	// Act
	const categories = lint(file, LUCIDE);

	// Assert
	expect(categories).toEqual(["plugin"]);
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

test.each([
	["a Next.js directive", "src/ui/x.tsx", `"use client";\nexport const x = 1;`],
	[
		"a parent-relative import behind ./",
		"src/features/a/x.ts",
		`import { y } from "./../b/y";\nexport const x = y;`,
	],
	[
		"a parent-relative import",
		"src/features/a/x.ts",
		`import { y } from "../b/y";\nexport const x = y;`,
	],
	[
		"devtools outside src/devtools.tsx",
		"src/routes/__root.tsx",
		`import { TanStackDevtools } from "@tanstack/react-devtools";\nexport const x = TanStackDevtools;`,
	],
	[
		"a bare render",
		"src/features/x.test.tsx",
		`import { render } from "@testing-library/react";\nexport const x = render;`,
	],
	[
		"a hook outside a use-<name> file",
		"src/features/shell/tab-links.ts",
		`export function useTab(): string {\n\treturn "";\n}`,
	],
	[
		"a literal aria-label",
		"src/features/x.tsx",
		`export const X = () => <button type="button" aria-label="Close" />;`,
	],
	[
		"a literal title in a mapped row",
		"src/features/x.tsx",
		`export const X = ({ xs }: { xs: string[] }) => <ul>{xs.map((i) => <li key={i} title="Close" />)}</ul>;`,
	],
	[
		"a literal title in a row mapped from a name starting with t",
		"src/features/x.tsx",
		`export const X = ({ tabs }: { tabs: string[] }) => <ul>{tabs.map((k) => <li key={k} title="One" />)}</ul>;`,
	],
	[
		"a literal aria-label in a memo component",
		"src/features/x.tsx",
		`import { memo } from "react";\nexport const X = memo(() => <button type="button" aria-label="Close" />);`,
	],
	[
		"a bare render through the test helper",
		"src/features/x.test.tsx",
		`import { render as bare } from "@/test/render";\nexport const x = bare;`,
	],
	[
		"a relative dynamic import",
		"src/features/x.ts",
		`export const x = () => import("../components/y");`,
	],
	[
		"a dynamic devtools import",
		"src/routes/__root.tsx",
		`export const x = () => import("@tanstack/react-devtools");`,
	],
	[
		"a physical class in a concatenation",
		"src/features/x.tsx",
		`export const X = () => <div className={"ml-2" + " hidden"} />;`,
	],
	[
		"a physical class in a cn call that is concatenated",
		"src/features/x.tsx",
		`import { cn } from "@/lib/utils";\nexport const X = ({ x }: { x: string }) => <div className={cn("ml-2") + x} />;`,
	],
	[
		"a physical class in a cn call with more than one argument",
		"src/features/x.tsx",
		`import { cn } from "@/lib/utils";\nexport const X = ({ x }: { x: string }) => <div className={cn("text-sm ml-2", x)} />;`,
	],
	[
		"a physical class in a cva call with variants",
		"src/features/x.ts",
		`import { cva } from "class-variance-authority";\nexport const x = cva("pl-2", { variants: {} });`,
	],
	[
		"an untagged template in a placeholder",
		"src/features/x.tsx",
		`export const X = ({ x }: { x: string }) => <input placeholder={\`Search \${x}\`} />;`,
	],
	[
		"a physical margin class",
		"src/features/x.tsx",
		`export const X = () => <div className="text-sm ml-2" />;`,
	],
])("%s fails", (_, file, content) => {
	// Act
	const categories = lint(file, content);

	// Assert
	expect(categories).toEqual(["plugin"]);
});

test.each([
	[
		"an alias import",
		"src/features/a/x.ts",
		`import { y } from "@/features/a/y";\nexport const x = y;`,
	],
	[
		"a sibling import",
		"src/features/a/x.ts",
		`import { y } from "./y";\nexport const x = y;`,
	],
	[
		"devtools in src/devtools.tsx",
		"src/devtools.tsx",
		`import { TanStackDevtools } from "@tanstack/react-devtools";\nexport const x = TanStackDevtools;`,
	],
	[
		"render in src/test",
		"src/test/render.tsx",
		`import { render } from "@testing-library/react";\nexport const x = render;`,
	],
	[
		"a hook in its use-<name> file",
		"src/features/shell/use-tab.ts",
		`export function useTab(): string {\n\treturn "";\n}`,
	],
	[
		"an empty alt",
		"src/features/x.tsx",
		`export const X = () => <img alt="" src="/a.png" />;`,
	],
	[
		"logical classes",
		"src/features/x.tsx",
		`export const X = () => <div className="ms-2 rounded-lg text-start" />;`,
	],
	[
		"a message descriptor with context",
		"src/features/x.tsx",
		`import { useLingui } from "@lingui/react/macro";\nexport const X = () => {\n\tconst { t } = useLingui();\n\treturn <button type="button" aria-label={t({ message: "Run", context: "verb" })} />;\n};`,
	],
	[
		"a plural in a title",
		"src/features/x.tsx",
		`import { plural } from "@lingui/core/macro";\nimport { useLingui } from "@lingui/react/macro";\nexport const X = ({ n }: { n: number }) => {\n\tconst { t } = useLingui();\n\treturn <p title={t\`\${plural(n, { one: "# run", other: "# runs" })}\`} />;\n};`,
	],
	[
		"a property read inside a translated title",
		"src/features/x.tsx",
		`import { useLingui } from "@lingui/react/macro";\nexport const X = ({ project }: { project: Record<string, string> }) => {\n\tconst { t } = useLingui();\n\treturn <p title={t\`Open \${project["display name"]}\`} />;\n};`,
	],
	[
		"a state compared in an aria-label",
		"src/features/x.tsx",
		`import { useLingui } from "@lingui/react/macro";\nexport const X = ({ status }: { status: string }) => {\n\tconst { t } = useLingui();\n\treturn <button type="button" aria-label={status === "pending" ? t\`Cancel\` : t\`Close\`} />;\n};`,
	],
	[
		"a side compared in a className",
		"src/features/x.tsx",
		`export const X = ({ side }: { side: string }) => <div className={side === "left" ? "ms-2" : "me-2"} />;`,
	],
	[
		"a physical side prop",
		"src/features/x.tsx",
		`export const X = () => <div data-side="left" />;`,
	],
])("%s passes", (_, file, content) => {
	// Act
	const categories = lint(file, content);

	// Assert
	expect(categories).toEqual([]);
});

test.each([
	["fetch", `export const x = () => fetch("/api/networks");`],
	["Intl", `export const x = new Intl.NumberFormat("en-GB");`],
])("%s fails", (_, content) => {
	// Act
	const categories = lint("src/features/x.ts", content);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedGlobals"]);
});

test("JSX text outside Lingui fails", () => {
	// Act
	const categories = lint(
		"src/features/x.tsx",
		`export const X = () => <p>Hello</p>;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noJsxLiterals"]);
});

test("JSX text in a test passes", () => {
	// Act
	const categories = lint(
		"src/features/x.test.tsx",
		`export const X = () => <p>Hello</p>;`,
	);

	// Assert
	expect(categories).toEqual([]);
});

test("a camelCase file name fails", () => {
	// Act
	const categories = lint("src/features/projectCard.ts", `export const x = 1;`);

	// Assert
	expect(categories).toEqual(["lint/style/useFilenamingConvention"]);
});

test("a route file name passes", () => {
	// Act
	const categories = lint("src/routes/_shell/$type.tsx", `export const x = 1;`);

	// Assert
	expect(categories).toEqual([]);
});
