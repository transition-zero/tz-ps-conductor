import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkBoundaries, type Rule } from "./check-boundaries";

type Tree = Record<string, string | null>;

const CLEAN: Tree = {
	"tsconfig.json": `{
		/* comments are legal in tsconfig */
		"compilerOptions": { "paths": { "#/*": ["./src/*"], "@/*": ["./src/*",], "@transitionzero/ui/*": ["./src/ui-toolkit/*"], }, },
	} // and so are trailing commas`,
	"package.json": JSON.stringify({
		dependencies: {
			react: "^19.2.0",
			recharts: "^3.8.0",
			"react-is": "^19.2.0",
		},
	}),
	"src/main.tsx": `import { getRouter } from "./router";\nimport "#/lib/format";`,
	"src/router.tsx": `import { routeTree } from "./routeTree.gen";`,
	"src/routeTree.gen.ts": `import { Route } from "./routes/index";`,
	"src/routes/index.tsx": [
		`import { Screen } from "#/features/projects/screen";`,
		`import "../ui/styles.css";`,
		`import { router } from "../router";`,
	].join("\n"),
	"src/features/projects/screen.tsx": [
		`import { Button } from "@/ui/components/button";`,
		`import { Button as NewButton } from "@transitionzero/ui/components/button";`,
		`import type { Project } from "#/sdk/generated/model/project";`,
		`import { format } from "../../lib/format";`,
		`import { Row } from "../shared/row";`,
		`export { useListProjects } from "#/sdk/generated/projects/projects";`,
		`const lazy = () => import("../shared/row");`,
		`const data = () => fetch("/projects");`,
	].join("\n"),
	"src/features/shared/row.tsx": `import { useQuery } from "@tanstack/react-query";`,
	"src/features/runs/run-status.tsx": `import type { useRender } from "@base-ui/react/use-render";`,
	"src/features/projects/screen.test.tsx": [
		`import { renderWithQuery } from "#/test/render";`,
		`import { Screen } from "./screen";`,
		`vi.mock("#/sdk/generated/projects/projects");`,
	].join("\n"),
	"src/lib/format.ts": `import { cn } from "#/ui/lib/utils";\nimport { customFetch } from "../sdk/client";`,
	"src/lib/data-grid/data-grid.tsx": `import { AgGridReact } from "ag-grid-react";\nimport type { ColDef } from "ag-grid-community";`,
	"src/lib/chart/line-chart.tsx": `import uPlot from "uplot";\nimport "uplot/dist/uPlot.min.css";`,
	"src/ui/styles.css": `@import "tailwindcss";\n@import "shadcn/tailwind.css";`,
	"src/ui/lib/utils.ts": `export { cn } from "cn";`,
	"src/ui/components/button.tsx": `import { Button as B } from "@base-ui/react/button";\nimport { cn } from "../lib/utils";`,
	"src/ui/components/button.test.tsx": `import { renderWithQuery } from "#/test/render";\nimport { Button } from "./button";`,
	"src/ui/hooks/use-mobile.ts": `import { useEffect } from "react";`,
	"src/ui/components/sonner.tsx": `import { Toaster } from "sonner";`,
	"src/features/runs/copy-button.tsx": `import { toast } from "sonner";`,
	"src/ui-toolkit/styles.css": `@import "tailwindcss";\n@import "shadcn/tailwind.css";`,
	"src/ui-toolkit/lib/utils.ts": `export { cn } from "cn";`,
	"src/ui-toolkit/components/button.tsx": `import { Button as B } from "@base-ui/react/button";\nimport { SunIcon } from "lucide-react";\nimport { cn } from "@transitionzero/ui/lib/utils";`,
	"src/ui-toolkit/components/button.test.tsx": `import { renderWithQuery } from "#/test/render";\nimport { Button } from "./button";`,
	"src/sdk/client.ts": "export async function customFetch() {}",
	"src/sdk/client.test.ts": `import { customFetch } from "./client";`,
	"src/sdk/generated/projects/projects.ts": `import { useQuery } from "@tanstack/react-query";\nimport { customFetch } from "../../client";\nimport type { Project } from "../model/project";`,
	"src/sdk/generated/model/project.ts": "export interface Project {}",
	"src/test/setup.ts": `import { server } from "./server";\nserver.listen({ onUnhandledFrame: "error" });`,
	"src/test/server.ts": `import { getProjectsMock } from "#/sdk/generated/projects/projects.msw";`,
	"src/test/render.tsx": `import { Screen } from "#/features/projects/screen";\nimport { router } from "#/router";`,
};

const roots: string[] = [];

function check(changes: Tree = {}) {
	const root = mkdtempSync(join(tmpdir(), "boundaries-"));
	roots.push(root);
	for (const [path, content] of Object.entries({ ...CLEAN, ...changes })) {
		if (content === null) {
			continue;
		}
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	return checkBoundaries(root);
}

afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the clean tree passes", () => {
	// Arrange
	const tree = {};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("a quoted onUnhandledFrame key passes", () => {
	// Arrange
	const tree: Tree = {
		"src/test/setup.ts": `import { server } from "./server";\nserver.listen({ "onUnhandledFrame": "error" });`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("a tree with no features or lib layer yet passes", () => {
	// Arrange
	const tree: Tree = {
		"src/features/projects/screen.tsx": null,
		"src/features/projects/screen.test.tsx": null,
		"src/features/shared/row.tsx": null,
		"src/lib/format.ts": null,
		"src/main.tsx": `import { getRouter } from "./router";`,
		"src/routes/index.tsx": `import "../ui/styles.css";`,
		"src/test/render.tsx": `import { router } from "#/router";`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("a stylesheet in the wrapper importing ag-grid passes, and one naming it in a comment", () => {
	// Arrange
	const tree: Tree = {
		"src/lib/data-grid/grid.css": `@import "ag-grid-community/styles/ag-grid.css";`,
		"src/features/shared/row.css": `/* @import "ag-grid-community/styles/ag-grid.css"; */`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("the toolkit importing the engines and the old ui importing the primitives pass", () => {
	// Arrange
	const tree: Tree = {
		"src/ui-toolkit/components/data-grid.tsx": `import { AgGridReact } from "ag-grid-react";\nimport { AgCharts } from "ag-charts-react";\nimport { Command } from "cmdk";\nimport { Panel } from "react-resizable-panels";`,
		"src/ui/components/command.tsx": `import { Command } from "cmdk";\nimport { Panel } from "react-resizable-panels";`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("a feature importing the toolkit's icons passes", () => {
	// Arrange
	const tree: Tree = {
		"src/ui-toolkit/icons/index.ts": `export * from "lucide-react";`,
		"src/features/shared/row.tsx": `import { BusGlyph, SunIcon } from "@transitionzero/ui/icons";`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("ui naming XMLHttpRequest only as a type passes", () => {
	// Arrange
	const tree: Tree = {
		"src/ui/hooks/use-mobile.ts": `export type Load = (xhr: XMLHttpRequest) => typeof fetch;`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("ui destructuring fetch from a local object passes", () => {
	// Arrange
	const tree: Tree = {
		"src/ui/hooks/use-mobile.ts": `export const pick = (options: { fetch: () => void }) => {\n\tconst { fetch: load } = options;\n\treturn load;\n};`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("ui globbing its own layer and excluding sdk passes", () => {
	// Arrange
	const tree: Tree = {
		"src/ui/hooks/use-mobile.ts": `export const modules = import.meta.glob(["./*.ts", "!../../sdk/**"]);`,
	};

	// Act
	const violations = check(tree);

	// Assert
	expect(violations).toEqual([]);
});

test("a tsconfig with a statement after the object is rejected", () => {
	// Arrange
	const tree: Tree = { "tsconfig.json": `{"compilerOptions":{}}\n);foo;(0` };

	// Act
	const act = () => check(tree);

	// Assert
	expect(act).toThrow("tsconfig.json: not JSON");
});

test("the script checks the tree when run through a symlinked path", () => {
	// Arrange
	const script = join(import.meta.dirname, "check-boundaries.ts");
	const linked = join(
		mkdtempSync(join(tmpdir(), "boundaries-link-")),
		"check.ts",
	);
	symlinkSync(script, linked);
	const run = (path: string) => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [path], {
			encoding: "utf8",
		});
		return { status, output: stdout + stderr };
	};

	// Act
	const direct = run(script);
	const throughLink = run(linked);

	// Assert
	expect(direct.output).not.toBe("");
	expect(throughLink).toEqual(direct);
	rmSync(dirname(linked), { recursive: true, force: true });
});

describe.each<[string, Rule, string, Tree]>([
	[
		"ui importing sdk by a relative path",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import { customFetch } from "../../sdk/client";`,
		},
	],
	[
		"ui loading sdk modules through import.meta.glob",
		"layer",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const modules = import.meta.glob("../../sdk/generated/**/*.ts");`,
		},
	],
	[
		"ui loading sdk modules through an import.meta.glob list",
		"layer",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const modules = import.meta.glob(["./*.ts", "#/sdk/**/*.ts"]);`,
		},
	],
	[
		"ui importing sdk through the @/ alias",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import { x } from "@/sdk/generated/projects/projects";`,
		},
	],
	[
		"ui importing an sdk type through the #/ alias",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import type { Project } from "#/sdk/generated/model/project";`,
		},
	],
	[
		"ui naming an sdk type in an import() type",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `type P = import("#/sdk/generated/model/project").Project;`,
		},
	],
	[
		"a ui test mocking an sdk module",
		"layer",
		"src/ui/components/button.test.tsx",
		{
			"src/ui/components/button.test.tsx": `vi.mock("#/sdk/generated/projects/projects");`,
		},
	],
	[
		"ui importing lib",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import { format } from "#/lib/format";`,
		},
	],
	[
		"ui importing a file outside src",
		"layer",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import pkg from "../../../package.json";`,
		},
	],
	[
		"the toolkit importing features",
		"layer",
		"src/ui-toolkit/components/button.tsx",
		{
			"src/ui-toolkit/components/button.tsx": `import { Screen } from "#/features/projects/screen";`,
		},
	],
	[
		"the toolkit importing the old ui",
		"layer",
		"src/ui-toolkit/components/button.tsx",
		{
			"src/ui-toolkit/components/button.tsx": `import { cn } from "#/ui/lib/utils";`,
		},
	],
	[
		"the toolkit importing lib",
		"layer",
		"src/ui-toolkit/components/button.tsx",
		{
			"src/ui-toolkit/components/button.tsx": `import { format } from "#/lib/format";`,
		},
	],
	[
		"a toolkit story importing a test fixture",
		"test-import",
		"src/ui-toolkit/components/stepper.stories.tsx",
		{
			"src/ui-toolkit/components/stepper.stories.tsx": `import { runFixture } from "#/test/fixtures";`,
		},
	],
	[
		"a toolkit story importing an sdk type",
		"layer",
		"src/ui-toolkit/components/timeline.stories.tsx",
		{
			"src/ui-toolkit/components/timeline.stories.tsx": `import type { Run } from "#/sdk/generated/model/run";`,
		},
	],
	[
		"a toolkit story importing a feature",
		"layer",
		"src/ui-toolkit/components/log-lines.stories.tsx",
		{
			"src/ui-toolkit/components/log-lines.stories.tsx": `import { LogLines } from "#/features/runs/solver-output";`,
		},
	],
	[
		"a feature importing Base UI",
		"primitive-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import { Button } from "@base-ui/react/button";`,
		},
	],
	[
		"a feature importing Lucide",
		"primitive-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import { SunIcon } from "lucide-react";`,
		},
	],
	[
		"a feature importing cmdk",
		"primitive-import",
		"src/features/shared/row.tsx",
		{ "src/features/shared/row.tsx": `import { Command } from "cmdk";` },
	],
	[
		"lib importing react-resizable-panels",
		"primitive-import",
		"src/lib/format.ts",
		{ "src/lib/format.ts": `import { Panel } from "react-resizable-panels";` },
	],
	[
		"an excepted run file importing cmdk",
		"primitive-import",
		"src/features/runs/run-status.tsx",
		{ "src/features/runs/run-status.tsx": `import { Command } from "cmdk";` },
	],
	[
		"a new feature importing sonner",
		"toast-import",
		"src/features/shared/row.tsx",
		{ "src/features/shared/row.tsx": `import { toast } from "sonner";` },
	],
	[
		"the toolkit importing sonner",
		"toast-import",
		"src/ui-toolkit/components/button.tsx",
		{
			"src/ui-toolkit/components/button.tsx": `import { toast } from "sonner";`,
		},
	],
	[
		"the old ui importing Lucide",
		"primitive-import",
		"src/ui/components/button.tsx",
		{
			"src/ui/components/button.tsx": `import { SunIcon } from "lucide-react";`,
		},
	],
	[
		"the toolkit's styles.css losing the shadcn import",
		"styles-import",
		"src/ui-toolkit/styles.css",
		{ "src/ui-toolkit/styles.css": `@import "tailwindcss";` },
	],
	[
		"sdk re-exporting from ui",
		"layer",
		"src/sdk/client.ts",
		{ "src/sdk/client.ts": `export { cn } from "#/ui/lib/utils";` },
	],
	[
		"sdk importing lib dynamically",
		"layer",
		"src/sdk/client.ts",
		{ "src/sdk/client.ts": `const lazy = () => import("../lib/format");` },
	],
	[
		"a generated sdk file importing ui",
		"layer",
		"src/sdk/generated/projects/projects.ts",
		{
			"src/sdk/generated/projects/projects.ts": `import { cn } from "../../../ui/lib/utils";`,
		},
	],
	[
		"lib importing features",
		"layer",
		"src/lib/format.ts",
		{
			"src/lib/format.ts": `import { Screen } from "#/features/projects/screen";`,
		},
	],
	[
		"lib importing routes",
		"layer",
		"src/lib/format.ts",
		{ "src/lib/format.ts": `import { Route } from "../routes/index";` },
	],
	[
		"lib importing a file outside src",
		"layer",
		"src/lib/format.ts",
		{ "src/lib/format.ts": `import pkg from "../../package.json";` },
	],
	[
		"features importing routes",
		"layer",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import { Route } from "#/routes/index";`,
		},
	],
	[
		"features importing a file outside src",
		"layer",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import pkg from "../../../package.json";`,
		},
	],
	[
		"app wiring importing features",
		"layer",
		"src/router.tsx",
		{
			"src/router.tsx": `import { Screen } from "./features/projects/screen";`,
		},
	],
	[
		"a feature importing a test helper",
		"test-import",
		"src/features/projects/screen.tsx",
		{
			"src/features/projects/screen.tsx": `import { renderWithQuery } from "#/test/render";`,
		},
	],
	[
		"a route importing the MSW server",
		"test-import",
		"src/routes/index.tsx",
		{ "src/routes/index.tsx": `import { server } from "../test/server";` },
	],
	[
		"a directory under src that is no layer",
		"unknown-layer",
		"src/hooks/use-thing.ts",
		{ "src/hooks/use-thing.ts": `export const x = 1;` },
	],
	[
		"a hand-written file in src/sdk",
		"sdk-hand-written",
		"src/sdk/helpers.ts",
		{ "src/sdk/helpers.ts": `export const x = 1;` },
	],
	[
		"a hand-written directory in src/sdk",
		"sdk-hand-written",
		"src/sdk/hooks/use-projects.ts",
		{ "src/sdk/hooks/use-projects.ts": `export const x = 1;` },
	],
	[
		"a nested components directory",
		"ui-layout",
		"src/ui/components/forms/input.tsx",
		{ "src/ui/components/forms/input.tsx": `export const x = 1;` },
	],
	[
		"a file in src/ui outside the CLI's directories",
		"ui-layout",
		"src/ui/network-card.tsx",
		{ "src/ui/network-card.tsx": `export const x = 1;` },
	],
	[
		"ui importing TanStack Query",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `import { useQuery } from "@tanstack/react-query";`,
		},
	],
	[
		"ui calling fetch",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const load = () => fetch("/networks");`,
		},
	],
	[
		"ui calling fetch through window",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const load = () => window.fetch("/networks");`,
		},
	],
	[
		"ui calling fetch through an element access on window",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const load = () => window["fetch"]("/networks");`,
		},
	],
	[
		"ui opening an XMLHttpRequest through globalThis",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const xhr = new globalThis.XMLHttpRequest();`,
		},
	],
	[
		"ui opening an XMLHttpRequest through an element access on globalThis",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const xhr = new globalThis["XMLHttpRequest"]();`,
		},
	],
	[
		"ui opening an XMLHttpRequest",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const xhr = new XMLHttpRequest();`,
		},
	],
	[
		"ui assigning fetch to a variable",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `const request = fetch;\nexport const load = () => request("/networks");`,
		},
	],
	[
		"ui passing fetch as an argument",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const load = (use: (f: unknown) => void) => use(fetch);`,
		},
	],
	[
		"ui passing fetch in a shorthand property",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const options = { fetch };`,
		},
	],
	[
		"ui assigning fetch through window to a variable",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `export const request = window.fetch;`,
		},
	],
	[
		"ui destructuring fetch from window under another name",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `const { fetch: request } = window;\nexport const load = () => request("/networks");`,
		},
	],
	[
		"ui destructuring XMLHttpRequest from globalThis by a string key",
		"ui-data-fetching",
		"src/ui/hooks/use-mobile.ts",
		{
			"src/ui/hooks/use-mobile.ts": `const { "XMLHttpRequest": Request } = globalThis;\nexport const xhr = new Request();`,
		},
	],
	[
		"a feature importing ag-grid",
		"grid-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import { AgGridReact } from "ag-grid-react";`,
		},
	],
	[
		"a feature naming an ag-grid type",
		"grid-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import type { ColDef } from "ag-grid-community";`,
		},
	],
	[
		"a test importing ag-grid outside the wrapper",
		"grid-import",
		"src/features/projects/screen.test.tsx",
		{
			"src/features/projects/screen.test.tsx": `import { agTestIdFor } from "ag-grid-community";`,
		},
	],
	[
		"a feature deep-importing an ag-grid file",
		"grid-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import "ag-grid-community/styles/ag-grid.css";`,
		},
	],
	[
		"a feature importing ag-grid dynamically",
		"grid-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `const grid = () => import("ag-grid-react");`,
		},
	],
	[
		"a feature importing ag-charts",
		"grid-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import { AgCharts } from "ag-charts-react";`,
		},
	],
	[
		"a feature importing uplot",
		"chart-import",
		"src/features/shared/row.tsx",
		{ "src/features/shared/row.tsx": `import uPlot from "uplot";` },
	],
	[
		"a feature importing an uplot stylesheet",
		"chart-import",
		"src/features/shared/row.tsx",
		{
			"src/features/shared/row.tsx": `import "uplot/dist/uPlot.min.css";`,
		},
	],
	[
		"a lib module beside the wrapper importing ag-grid",
		"grid-import",
		"src/lib/format.ts",
		{ "src/lib/format.ts": `import { themeQuartz } from "ag-grid-community";` },
	],
	[
		"a stylesheet outside the wrapper importing an ag-grid stylesheet",
		"grid-import",
		"src/ui/styles.css",
		{
			"src/ui/styles.css": `@import "tailwindcss";\n@import "shadcn/tailwind.css";\n@import "ag-grid-community/styles/ag-grid.css";`,
		},
	],
	[
		"a stylesheet outside the wrapper importing ag-grid through url()",
		"grid-import",
		"src/features/shared/row.css",
		{
			"src/features/shared/row.css": `@import url("ag-grid-community/styles/ag-theme-quartz.css");`,
		},
	],
	[
		"styles.css losing the shadcn import",
		"styles-import",
		"src/ui/styles.css",
		{ "src/ui/styles.css": `@import "tailwindcss";` },
	],
	[
		"styles.css keeping the shadcn import only in a comment",
		"styles-import",
		"src/ui/styles.css",
		{
			"src/ui/styles.css": `@import "tailwindcss";\n/* @import "shadcn/tailwind.css"; */`,
		},
	],
	[
		"MSW warning on an unhandled request",
		"msw-unhandled",
		"src/test/setup.ts",
		{ "src/test/setup.ts": `server.listen({ onUnhandledFrame: "warn" });` },
	],
	[
		"MSW listening in error mode in a helper beside a warning listen",
		"msw-unhandled",
		"src/test/setup.ts",
		{
			"src/test/setup.ts": `server.listen({ onUnhandledFrame: "warn" });\nexport const strict = () => server.listen({ onUnhandledFrame: "error" });`,
		},
	],
	[
		"MSW spreading options after the error setting",
		"msw-unhandled",
		"src/test/setup.ts",
		{
			"src/test/setup.ts": `const overrides = { onUnhandledFrame: "warn" };\nserver.listen({ onUnhandledFrame: "error", ...overrides });`,
		},
	],
	[
		"MSW naming the error setting only in a comment",
		"msw-unhandled",
		"src/test/setup.ts",
		{
			"src/test/setup.ts": `// onUnhandledFrame: "error"\nserver.listen();`,
		},
	],
	[
		"recharts with no react-is",
		"react-is",
		"package.json",
		{
			"package.json": JSON.stringify({
				dependencies: { react: "^19.2.0", recharts: "^3.8.0" },
			}),
		},
	],
	[
		"recharts with no react-is and a React range with no digits",
		"react-is",
		"package.json",
		{
			"package.json": JSON.stringify({
				dependencies: { react: "latest", recharts: "^3.8.0" },
			}),
		},
	],
	[
		"recharts with React and react-is ranges that have no digits",
		"react-is",
		"package.json",
		{
			"package.json": JSON.stringify({
				dependencies: {
					react: "latest",
					recharts: "^3.8.0",
					"react-is": "latest",
				},
			}),
		},
	],
	[
		"react-is a major behind React",
		"react-is",
		"package.json",
		{
			"package.json": JSON.stringify({
				dependencies: { react: "^19.2.0", recharts: "^3.8.0" },
				devDependencies: { "react-is": "^18.3.1" },
			}),
		},
	],
])("%s", (_name, rule, file, changes) => {
	test(`fails with ${rule} on ${file}`, () => {
		// Arrange
		const tree = changes;

		// Act
		const violations = check(tree);

		// Assert
		expect(violations).toMatchObject([{ rule, file }]);
	});
});
