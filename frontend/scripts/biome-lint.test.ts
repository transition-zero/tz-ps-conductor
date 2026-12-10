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

const PLUGIN = {
	useClient: "Next.js directives do nothing in this Vite SPA: remove it.",
	relative: "Import through @/, not a ../ path.",
	cn: "Import cn from @/lib/utils, which knows the tokens.",
	lucide:
		"Import icons from @/ui/icons, the one place that imports lucide-react.",
	devtools:
		"The devtools load only from src/devtools.tsx: inside the route tree they throw on unmount under jsdom.",
	render:
		"Render through renderWithQuery or renderWithRouter from @/test/render.",
	timeout:
		"Wait on the event, not a longer timeout: src/test/setup.ts sets the one limit.",
	viWait:
		"Wait with waitFor from @/test/render, which takes the one limit src/test/setup.ts sets.",
	syncAct:
		"Give an awaited act an async callback, so React flushes with the act flag still set.",
	reactAct:
		"Take act from @/test/render: React's own act never sets the act flag.",
	hook: "A hook's file is use-<name>.ts: move it to a file of its own.",
	lingui: "Pass this text through Lingui: t`…` from useLingui().",
	logical:
		"Use logical classes: ms-, me-, ps-, pe-, start-, end-, text-start, rounded-s.",
	intl: "Format through i18n.number() and i18n.date() from useLingui(), which use the active locale.",
	charts:
		"Only the chart renderer, renderer-tanstack.tsx and its definitions, imports the charting library and D3.",
};

const roots: string[] = [];

// A plugin's diagnostic is returned as its message, so a case pins which rule fired.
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
		diagnostics: { category: string; message: string }[];
	};
	return [
		...new Set(
			report.diagnostics.map(({ category, message }) =>
				category === "plugin" ? message : category,
			),
		),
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
	["src/ui", "@tz-ps-conductor/sdk/client"],
	["src/components", "@tz-ps-conductor/sdk/client"],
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

test.each([
	["src/features/expressions/x.tsx", "@/features/constraints/y"],
	["src/features/expressions/x.tsx", "@/features/statistics/y"],
	["src/features/expressions/x.test.tsx", "@/features/constraints/y"],
	["src/features/expressions/x.tsx", "@/routes/__root"],
	["src/features/expressions/x.tsx", "msw"],
])("%s importing %s fails", (file, path) => {
	// Act
	const categories = lint(
		file,
		`import { x } from "${path}";\nexport const Fixture = x;`,
	);

	// Assert
	expect(categories).toEqual(["lint/style/noRestrictedImports"]);
});

test.each([
	["src/features/expressions/x.tsx", "@/features/forms/y"],
	["src/features/expressions/x.test.tsx", "msw"],
])("%s importing %s passes", (file, path) => {
	// Act
	const categories = lint(
		file,
		`import { x } from "${path}";\nexport const Fixture = x;`,
	);

	// Assert
	expect(categories).toEqual([]);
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
	expect(categories).toEqual([PLUGIN.cn]);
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
	expect(categories).toEqual([PLUGIN.lucide]);
});

test("importing lucide-react in src/ui/icons.tsx passes", () => {
	// Act
	const categories = lint("src/ui/icons.tsx", LUCIDE);

	// Assert
	expect(categories).toEqual([]);
});

test.each([
	["src/components/chart/chart-panel.tsx", `export * from "@tanstack/charts";`],
	["src/features/x.tsx", `export * from "@tanstack/charts/react";`],
	[
		"src/components/chart/x.test.tsx",
		`export * from "@tanstack/charts/polar";`,
	],
	[
		"src/components/chart/renderer-tanstack.test.tsx",
		`export * from "@tanstack/charts";`,
	],
	["src/features/x.tsx", `export * from "d3-zoom";`],
	["src/features/x.tsx", `export * from "d3";`],
	["src/features/x.tsx", `export const x = () => import("@tanstack/charts");`],
])("importing the charting library in %s fails", (file, source) => {
	// Act
	const categories = lint(file, source);

	// Assert
	expect(categories).toEqual([PLUGIN.charts]);
});

test.each([
	"src/components/chart/renderer-tanstack.tsx",
	"src/components/chart/renderer-tanstack-definitions.ts",
])("importing the charting library in %s passes", (file) => {
	// Act
	const categories = lint(
		file,
		`import { barY } from "@tanstack/charts";\nimport { scaleLinear } from "d3-scale";\nexport const Fixture = [barY, scaleLinear];`,
	);

	// Assert
	expect(categories).toEqual([]);
});

test.each(["msw", "@faker-js/faker", "@/test/render"])(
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
	[
		"a Next.js directive",
		"src/ui/x.tsx",
		`"use client";\nexport const x = 1;`,
		PLUGIN.useClient,
	],
	[
		"a parent-relative import behind ./",
		"src/features/a/x.ts",
		`import { y } from "./../b/y";\nexport const x = y;`,
		PLUGIN.relative,
	],
	[
		"a parent-relative import",
		"src/features/a/x.ts",
		`import { y } from "../b/y";\nexport const x = y;`,
		PLUGIN.relative,
	],
	[
		"devtools outside src/devtools.tsx",
		"src/routes/__root.tsx",
		`import { TanStackDevtools } from "@tanstack/react-devtools";\nexport const x = TanStackDevtools;`,
		PLUGIN.devtools,
	],
	[
		"a bare render",
		"src/features/x.test.tsx",
		`import { render } from "@testing-library/react";\nexport const x = render;`,
		PLUGIN.render,
	],
	[
		"a waitFor with its own timeout",
		"src/features/x.test.tsx",
		`import { waitFor } from "@testing-library/react";\nexport const x = () => waitFor(() => {}, { timeout: 5000 });`,
		PLUGIN.timeout,
	],
	[
		"a waitFor with a quoted timeout",
		"src/features/x.test.tsx",
		`import { waitFor } from "@testing-library/react";\nexport const x = () => waitFor(() => {}, { "timeout": 5000 });`,
		PLUGIN.timeout,
	],
	[
		"a wait through vi.waitFor",
		"src/features/x.test.tsx",
		`import { vi } from "vitest";\nexport const x = () => vi.waitFor(() => {}, { timeout: 5000 });`,
		PLUGIN.viWait,
	],
	[
		"a wait through vi.waitUntil",
		"src/features/x.test.tsx",
		`import { vi } from "vitest";\nexport const x = () => vi.waitUntil(() => true);`,
		PLUGIN.viWait,
	],
	[
		"a findBy query with its own timeout",
		"src/features/x.test.tsx",
		`import { screen } from "@testing-library/react";\nexport const x = () => screen.findByText("G1", {}, { timeout: 5000 });`,
		PLUGIN.timeout,
	],
	[
		"an awaited act with a sync callback",
		"src/features/x.test.tsx",
		`import { act } from "@/test/render";\nexport const x = async (f: () => void) => {\n\tawait act(() => f());\n};`,
		PLUGIN.syncAct,
	],
	[
		"act imported from react",
		"src/features/x.test.tsx",
		`import { act } from "react";\nexport const x = act;`,
		PLUGIN.reactAct,
	],
	[
		"act renamed on import from react",
		"src/features/x.test.tsx",
		`import { act as reactAct } from "react";\nexport const x = reactAct;`,
		PLUGIN.reactAct,
	],
	[
		"a hook outside a use-<name> file",
		"src/features/shell/tab-links.ts",
		`export function useTab(): string {\n\treturn "";\n}`,
		PLUGIN.hook,
	],
	[
		"a literal aria-label",
		"src/features/x.tsx",
		`export const X = () => <button type="button" aria-label="Close" />;`,
		PLUGIN.lingui,
	],
	[
		"a literal title in a mapped row",
		"src/features/x.tsx",
		`export const X = ({ xs }: { xs: string[] }) => <ul>{xs.map((i) => <li key={i} title="Close" />)}</ul>;`,
		PLUGIN.lingui,
	],
	[
		"a literal title in a row mapped from a name starting with t",
		"src/features/x.tsx",
		`export const X = ({ tabs }: { tabs: string[] }) => <ul>{tabs.map((k) => <li key={k} title="One" />)}</ul>;`,
		PLUGIN.lingui,
	],
	[
		"a literal aria-label in a memo component",
		"src/features/x.tsx",
		`import { memo } from "react";\nexport const X = memo(() => <button type="button" aria-label="Close" />);`,
		PLUGIN.lingui,
	],
	[
		"a bare render through the test helper",
		"src/features/x.test.tsx",
		`import { render as bare } from "@/test/render";\nexport const x = bare;`,
		PLUGIN.render,
	],
	[
		"a relative dynamic import",
		"src/features/x.ts",
		`export const x = () => import("../components/y");`,
		PLUGIN.relative,
	],
	[
		"a dynamic devtools import",
		"src/routes/__root.tsx",
		`export const x = () => import("@tanstack/react-devtools");`,
		PLUGIN.devtools,
	],
	[
		"a physical class in a concatenation",
		"src/features/x.tsx",
		`export const X = () => <div className={"ml-2" + " hidden"} />;`,
		PLUGIN.logical,
	],
	[
		"a physical class in a cn call that is concatenated",
		"src/features/x.tsx",
		`import { cn } from "@/lib/utils";\nexport const X = ({ x }: { x: string }) => <div className={cn("ml-2") + x} />;`,
		PLUGIN.logical,
	],
	[
		"a physical class in a cn call with more than one argument",
		"src/features/x.tsx",
		`import { cn } from "@/lib/utils";\nexport const X = ({ x }: { x: string }) => <div className={cn("text-sm ml-2", x)} />;`,
		PLUGIN.logical,
	],
	[
		"a physical class in a cva call with variants",
		"src/features/x.ts",
		`import { cva } from "class-variance-authority";\nexport const x = cva("pl-2", { variants: {} });`,
		PLUGIN.logical,
	],
	[
		"an untagged template in a placeholder",
		"src/features/x.tsx",
		`export const X = ({ x }: { x: string }) => <input placeholder={\`Search \${x}\`} />;`,
		PLUGIN.lingui,
	],
	[
		"a physical margin class",
		"src/features/x.tsx",
		`export const X = () => <div className="text-sm ml-2" />;`,
		PLUGIN.logical,
	],
	[
		"a bare parent import",
		"src/features/a/x.ts",
		`import { y } from "..";\nexport const x = y;`,
		PLUGIN.relative,
	],
	[
		"a hook in an export list",
		"src/features/shell/tab-links.ts",
		`function useTab(): string {\n\treturn "";\n}\nexport { useTab };`,
		PLUGIN.hook,
	],
	[
		"a default-exported hook",
		"src/features/shell/tab-links.ts",
		`export default function useTab(): string {\n\treturn "";\n}`,
		PLUGIN.hook,
	],
	[
		"a namespace import of Testing Library",
		"src/features/x.test.tsx",
		`import * as rtl from "@testing-library/react";\nexport const x = rtl;`,
		PLUGIN.render,
	],
	[
		"a literal fallback in a title",
		"src/features/x.tsx",
		`export const X = ({ n }: { n?: string }) => <p title={n ?? "Untitled"} />;`,
		PLUGIN.lingui,
	],
	[
		"a literal branch in a title",
		"src/features/x.tsx",
		`export const X = ({ x }: { x: boolean }) => <p title={x ? "Open" : "Shut"} />;`,
		PLUGIN.lingui,
	],
	[
		"Intl at runtime",
		"src/features/x.ts",
		`export const x = new Intl.NumberFormat("en-GB");`,
		PLUGIN.intl,
	],
	[
		"Intl beside a Collator",
		"src/features/x.ts",
		`export const x = [new Intl.Collator(), new Intl.DateTimeFormat()];`,
		PLUGIN.intl,
	],
	[
		"Intl inside a Collator's arguments",
		"src/features/x.ts",
		`export const x = new Intl.Collator(new Intl.Locale("en"));`,
		PLUGIN.intl,
	],
	[
		"a dynamic import of cn",
		"src/features/x.ts",
		`export const x = () => import("cn");`,
		PLUGIN.cn,
	],
	[
		"a dynamic import of lucide-react",
		"src/features/x.ts",
		`export const x = () => import("lucide-react");`,
		PLUGIN.lucide,
	],
	[
		"a physical class as a cn object key",
		"src/features/x.tsx",
		`import { cn } from "@/lib/utils";\nexport const X = ({ open }: { open: boolean }) => <div className={cn({ "ml-2": open })} />;`,
		PLUGIN.logical,
	],
	[
		"a relative dynamic import across lines",
		"src/features/x.ts",
		`export const x = () =>\n\timport(\n\t\t"../components/a-module-with-a-name-long-enough-to-wrap"\n\t);`,
		PLUGIN.relative,
	],
	[
		"a dynamic import of lucide-react behind a comment",
		"src/features/x.ts",
		`export const x = () =>\n\timport(\n\t\t// lazy\n\t\t"lucide-react"\n\t);`,
		PLUGIN.lucide,
	],
	[
		"a re-export of lucide-react",
		"src/features/x.ts",
		`export * from "lucide-react";`,
		PLUGIN.lucide,
	],
])("%s fails", (_, file, content, message) => {
	// Act
	const categories = lint(file, content);

	// Assert
	expect(categories).toEqual([message]);
});

test.each([
	[
		"a wait without a timeout",
		"src/features/x.test.tsx",
		`import { screen, waitFor } from "@testing-library/react";\nexport const x = () => waitFor(() => screen.findByText("G1", {}, { exact: false }), { interval: 10 });`,
	],
	[
		"a timeout inside a wait's callback",
		"src/features/x.test.tsx",
		`import { waitFor } from "@testing-library/react";\nexport const x = (read: (o: { timeout: number }) => void) => waitFor(() => read({ timeout: 1 }));`,
	],
	[
		"a timeout passed to a lookup named like a query",
		"src/features/x.ts",
		`export const x = (service: { findById: (o: { timeout: number }) => void }) => service.findById({ timeout: 1 });`,
	],
	[
		"a timeout outside a wait",
		"src/features/x.test.ts",
		`export const x = (run: (o: { timeout: number }) => void) => run({ timeout: 60_000 });`,
	],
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
		"an awaited act with an async callback",
		"src/features/x.test.tsx",
		`import { act } from "@/test/render";\nexport const x = async (f: () => void) => {\n\tawait act(async () => f());\n};`,
	],
	[
		"an act that is not awaited",
		"src/features/x.test.tsx",
		`import { act } from "@/test/render";\nexport const x = (f: () => void) => act(() => f());`,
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
	[
		"the directory's own index",
		"src/features/a/x.ts",
		`import { y } from ".";\nexport const x = y;`,
	],
	[
		"a call's argument in a title",
		"src/features/x.tsx",
		`import { format } from "@/features/format";\nexport const X = ({ n }: { n: string }) => <p title={format(n, "short")} />;`,
	],
	[
		"a key in an aria-label",
		"src/features/x.tsx",
		`export const X = ({ labels }: { labels: Record<string, string> }) => <button type="button" aria-label={labels["close-button"]} />;`,
	],
	[
		"a variant key in a cva call",
		"src/features/x.ts",
		`import { cva } from "class-variance-authority";\nexport const x = cva("ms-2", { variants: { side: { left: "ms-2", right: "me-2" } }, defaultVariants: { side: "left" } });`,
	],
	[
		"Intl in a type",
		"src/features/x.ts",
		`export const x = (options: Intl.DateTimeFormatOptions) => options;`,
	],
	[
		"Intl.Collator to sort",
		"src/features/x.ts",
		`export const x = new Intl.Collator(undefined, { numeric: true });`,
	],
	[
		"fetch in an end-to-end test",
		"e2e/seed.ts",
		`export const seed = () => fetch("/api/networks");`,
	],
	[
		"a namespace import of the test helpers",
		"src/features/x.test.tsx",
		`import * as r from "@/test/render";\nexport const x = r.renderWithRouter;`,
	],
	[
		"a cva variant named like a class",
		"src/components/x.ts",
		`import { cva } from "class-variance-authority";\nexport const x = cva("flex", { variants: { icon: { "left-icon": "flex-row" } } });`,
	],
	[
		"an object key in a className outside cn",
		"src/features/x.tsx",
		`export const X = () => <div className={Object.values({ "left-panel": "ms-2" }).join(" ")} />;`,
	],
	[
		"a lookup key in a dynamic import",
		"src/features/x.ts",
		`const paths: Record<string, string> = {};\nexport const x = () => import(paths["../a"]);`,
	],
])("%s passes", (_, file, content) => {
	// Act
	const categories = lint(file, content);

	// Assert
	expect(categories).toEqual([]);
});

test("fetch fails", () => {
	// Act
	const categories = lint(
		"src/features/x.ts",
		`export const x = () => fetch("/api/networks");`,
	);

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
