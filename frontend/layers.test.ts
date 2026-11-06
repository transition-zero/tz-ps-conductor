import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

const UI = "src/ui imports only src/ui.";
const SDK = "src/sdk imports only src/sdk.";
const LIB = "src/lib imports only src/lib, src/ui and src/sdk.";
const FEATURES = "src/features may not import src/routes or the app files.";
const APP = "The app files may not import src/features.";
const TEST = "Only tests import src/test.";
const GRID =
	"ag-grid-* and ag-charts-* are imported only in src/lib/data-grid.";
const CHART = "uplot is imported only in src/lib/chart.";
const FETCH = "src/ui fetches no data.";
const LAYOUT =
	"Not a place in the layout: src/ holds the layers in CLAUDE.md, src/ui only flat components/, hooks/ and lib/, src/sdk only client.ts beside generated/.";

const CASES: Record<string, [source: string, expected: string[]]> = {
	"src/main.tsx": [
		`import { r } from "./router"; import { f } from "./features/n/a"; export const x = [r, f];`,
		[APP],
	],
	"src/routes/_shell/index.tsx": [
		`import { f } from "@/features/n/a"; import { r } from "@/router"; import { t } from "@/test/render"; export const x = [f, r, t];`,
		[TEST],
	],
	"src/features/n/a.ts": [
		`import { l } from "@/lib/x/a"; import { b } from "@/ui/components/button"; import { r } from "@/routes/_shell"; const m = import("@/router"); export const x = [l, b, r, m];`,
		[FEATURES, FEATURES],
	],
	"src/features/n/a.test.ts": [
		`import { t } from "@/test/render"; vi.mock("@/sdk/client"); export const x = [t];`,
		[],
	],
	"src/lib/x/a.ts": [
		`import { b } from "@/ui/components/button"; import { s } from "../../sdk/client"; import { f } from "../../features/n/a"; import { t } from "../../test/render"; export const x = [b, s, f, t];`,
		[LIB, TEST],
	],
	"src/sdk/client.ts": [
		`import { u } from "@/ui/lib/utils"; import { g } from "./generated/a"; import { o } from "../lib/x/a"; export const x = [u, g, o];`,
		[SDK, SDK],
	],
	"src/ui/lib/utils.ts": [`export const cn = () => "";`, []],
	"src/ui/components/button.tsx": [
		`import { a } from "@/lib/x/a"; import { b } from "../lib/utils"; import { c } from "@/ui/lib/utils"; import { q } from "@tanstack/react-query"; export const x = [a, b, c, q];`,
		[UI, FETCH],
	],
	"src/ui/components/fetches.tsx": [
		`export const x = () => [fetch("/a"), window.fetch("/b"), globalThis.XMLHttpRequest, api.fetch(), window.location];`,
		[FETCH, FETCH, FETCH],
	],
	"src/ui/components/button.test.tsx": [
		`import { t } from "@/test/render"; import { f } from "../../features/n/a"; vi.mock("@/sdk/client"); export const x = [t, f];`,
		[UI, UI],
	],
	"src/test/render.tsx": [
		`import { f } from "@/features/n/a"; export const x = [f];`,
		[],
	],
	"src/ui/components/alias.tsx": [
		`import { a } from "#/lib/x/a"; import { s } from "#/sdk/client"; import { c } from "#/ui/lib/utils"; export const x = [a, s, c];`,
		[UI, UI],
	],
	"src/lib/data-grid/grid.tsx": [
		`import { AgGridReact } from "ag-grid-react"; import type { ColDef } from "ag-grid-community"; export const x = [AgGridReact];`,
		[],
	],
	"src/lib/chart/line-chart.tsx": [
		`import uPlot from "uplot"; import "uplot/dist/uPlot.min.css"; export const x = [uPlot];`,
		[],
	],
	"src/features/n/table.tsx": [
		`import { AgGridReact } from "ag-grid-react"; import uPlot from "uplot"; import { gridTestId } from "#/lib/data-grid/testing"; export const x = [AgGridReact, uPlot, gridTestId];`,
		[GRID, CHART],
	],
	"src/features/n/table.css": [
		`@import "ag-grid-community/styles/ag-grid.css";\n@import url("uplot/dist/uPlot.min.css");\n@import "tailwindcss";`,
		[GRID, CHART],
	],
	"src/lib/data-grid/grid.css": [
		`@import "ag-grid-community/styles/ag-grid.css";`,
		[],
	],
	"src/stuff/a.ts": [`export const x = 1;`, [LAYOUT]],
	"src/ui/components/nested/a.tsx": [`export const x = 1;`, [LAYOUT]],
	"src/sdk/other.ts": [`export const x = 1;`, [LAYOUT]],
};

test("layers.grit and layers-css.grit hold the layer rules", () => {
	// Arrange
	const root = mkdtempSync(join(tmpdir(), "layers-"));
	for (const plugin of ["layers.grit", "layers-css.grit"]) {
		copyFileSync(join(import.meta.dirname, plugin), join(root, plugin));
	}
	writeFileSync(
		join(root, "biome.json"),
		JSON.stringify({
			plugins: ["./layers.grit", "./layers-css.grit"],
			linter: { rules: { recommended: false } },
		}),
	);
	for (const [file, [source]] of Object.entries(CASES)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), source);
	}

	// Act
	let output: string;
	try {
		output = execFileSync(
			join(import.meta.dirname, "node_modules/.bin/biome"),
			["lint", "--reporter=json", "src"],
			{ cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
	} catch (error) {
		output = (error as { stdout: string }).stdout;
	}
	const found: Record<string, string[]> = {};
	for (const { message, location } of JSON.parse(output).diagnostics) {
		found[location.path] = [...(found[location.path] ?? []), message];
	}

	// Assert
	for (const [file, [, expected]] of Object.entries(CASES)) {
		expect(found[file] ?? [], file).toEqual(expected);
	}
});
