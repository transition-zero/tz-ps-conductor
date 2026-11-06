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
	"src/stuff/a.ts": [`export const x = 1;`, [LAYOUT]],
	"src/ui/components/nested/a.tsx": [`export const x = 1;`, [LAYOUT]],
	"src/sdk/other.ts": [`export const x = 1;`, [LAYOUT]],
};

test("layers.grit holds the layer rules", () => {
	// Arrange
	const root = mkdtempSync(join(tmpdir(), "layers-"));
	copyFileSync(
		join(import.meta.dirname, "layers.grit"),
		join(root, "layers.grit"),
	);
	writeFileSync(
		join(root, "biome.json"),
		JSON.stringify({
			plugins: ["./layers.grit"],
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
