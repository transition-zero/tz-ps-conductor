import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compile } from "tailwindcss";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

// Figma token → CSS variable(s) → light → dark, as the design's mapping table lists them.
const COLOURS: [string, string[], string, string][] = [
	["surface/canvas", ["--background"], "#f5f5f4", "#121212"],
	["surface/panel", ["--card", "--popover", "--sidebar"], "#ffffff", "#1c1c1c"],
	["surface/raised", ["--muted"], "#fafaf9", "#262626"],
	["surface/hover", ["--accent", "--sidebar-accent"], "#f0efed", "#2a2a2a"],
	["surface/press", ["--secondary"], "#e7e5e4", "#333333"],
	["border/line", ["--border", "--sidebar-border"], "#e7e5e4", "#2e2e2e"],
	["border/line-strong", ["--border-strong", "--input"], "#d6d3d1", "#444444"],
	[
		"text/fg",
		[
			"--foreground",
			"--card-foreground",
			"--popover-foreground",
			"--secondary-foreground",
			"--accent-foreground",
			"--sidebar-foreground",
			"--sidebar-accent-foreground",
		],
		"#1c1917",
		"#f7f7f7",
	],
	["text/fg-2", ["--foreground-secondary"], "#44403c", "#d0d0d0"],
	["text/muted", ["--muted-foreground"], "#5c5752", "#b6b6b6"],
	["text/faint", ["--foreground-faint"], "#706b68", "#a5a5a5"],
	[
		"accent/accent",
		["--brand", "--ring", "--sidebar-ring"],
		"#3568d6",
		"#ffb405",
	],
	["accent/accent-hi", ["--brand-hover"], "#2c57b6", "#ffc53d"],
	["accent/accent-fg", ["--brand-foreground"], "#ffffff", "#1a1306"],
	["accent/accent-soft", ["--brand-soft"], "#3568d6 9%", "#ffb405 14%"],
	["accent/accent-line", ["--brand-line"], "#3568d6 38%", "#ffb405 45%"],
	["status/pos", ["--success"], "#038c08", "#2fb67c"],
	["status/neg", ["--destructive"], "#c33717", "#f25757"],
	["status/warn", ["--warning"], "#b8860b", "#fe8348"],
	["status/info", ["--info"], "#4f74b8", "#8fb0e8"],
	["series/s1", ["--chart-1"], "#1f283d", "#a9bde3"],
	["series/s2", ["--chart-2"], "#3d5a8c", "#7d9ad3"],
	["series/s3", ["--chart-3"], "#5f82bf", "#5a79b8"],
	["series/s4", ["--chart-4"], "#8fadde", "#c5d5f0"],
	["series/s5", ["--chart-5"], "#2f9aa6", "#4fb6c0"],
	[
		"button/primary-bg",
		["--primary", "--sidebar-primary"],
		"#020d55",
		"#ffb405",
	],
	["button/primary-bg-hover", ["--primary-hover"], "#020a40", "#ffc53d"],
	[
		"button/primary-fg",
		["--primary-foreground", "--sidebar-primary-foreground"],
		"#ffffff",
		"#1a1306",
	],
];

// Figma token → CSS variable → value, the same in both modes.
const SIZES: [string, string, string][] = [
	["radius/control · 8", "--radius", "0.5rem"],
	["radius/panel · 14", "--radius-panel", "0.875rem"],
	["the map toolbar · 12", "--radius-toolbar", "0.75rem"],
	["radius/float · 20", "--radius-float", "1.25rem"],
	["radius/badge · 9999", "--radius-badge", "9999px"],
	["size/control-height · 40px", "--spacing-control", "2.5rem"],
	["size/control-height · 26px (sm)", "--spacing-control-sm", "1.625rem"],
	["size/row-height · 52px", "--spacing-row", "3.25rem"],
	["size/header-height · 64px", "--spacing-header", "4rem"],
	["size/shell-top · 48px", "--spacing-shell-top", "3rem"],
	["the tab row · 46px", "--spacing-tab-row", "2.875rem"],
	["type · Figtree", "--font-sans", "Figtree Variable"],
	[
		"Shadow/float",
		"--shadow-float",
		"0 0 0 1px rgb(0 0 0 / 6%), 0 12px 32px -8px rgb(20 20 40 / 18%)",
	],
	[
		"the pressed segment",
		"--shadow-segment",
		"0 1px 1px rgb(0 0 0 / 6%), 0 2px 4px rgb(0 0 0 / 7%)",
	],
];

function block(selector: string) {
	const match = css.match(
		new RegExp(`^${selector.replace(".", "\\.")} \\{([^}]*)\\}`, "m"),
	);
	if (!match?.[1]) {
		throw new Error(`no ${selector} block`);
	}
	return Object.fromEntries(
		[...match[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
			name,
			value,
		]),
	);
}

const MODE_FREE = ["--radius"];

test("--radius is declared once, in :root, as shadcn declares it", () => {
	// Arrange
	const light = block(":root");
	const dark = block(".dark");

	// Act
	const declarations = css.match(/--radius:/g) ?? [];

	// Assert
	expect(light["--radius"]).toBe("0.5rem");
	expect(dark["--radius"]).toBeUndefined();
	expect(declarations).toHaveLength(1);
});

test("the light and dark blocks declare the same variable set", () => {
	// Arrange
	const light = block(":root");
	const dark = block(".dark");

	// Act
	const lightNames = Object.keys(light)
		.filter((name) => !MODE_FREE.includes(name))
		.sort();
	const darkNames = Object.keys(dark).sort();

	// Assert
	expect(lightNames.length).toBeGreaterThan(0);
	expect(darkNames).toEqual(lightNames);
});

test.each(COLOURS)(
	"%s is in both modes",
	(_token, variables, lightValue, darkValue) => {
		// Arrange
		const light = block(":root");
		const dark = block(".dark");

		// Act
		const found = variables.map((name) => [light[name], dark[name]]);

		// Assert
		for (const [lightFound, darkFound] of found) {
			expect(lightFound).toContain(lightValue);
			expect(darkFound).toContain(darkValue);
		}
	},
);

test.each(SIZES)("%s is declared", (_token, variable, value) => {
	// Arrange
	const declaration = new RegExp(`${variable}:\\s*([^;]+);`);

	// Act
	const found = css.match(declaration)?.[1];

	// Assert
	expect(found).toContain(value);
});

const NAMED_UTILITIES = [
	"z-overlay",
	"duration-fast",
	"duration-base",
	"ease-standard",
	"shadow-panel",
	"shadow-float",
	"shadow-segment",
	"h-control",
	"h-control-sm",
	"h-row",
	"h-header",
	"h-shell-top",
	"h-tab-row",
	"rounded-panel",
	"rounded-toolbar",
	"rounded-float",
	"rounded-badge",
];

test.each(NAMED_UTILITIES)(
	"the token behind %s is in a namespace Tailwind reads",
	async (utility) => {
		// Arrange
		const themes =
			css
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.match(/^@theme(?: inline)? \{[^}]*\}/gm) ?? [];
		const compiler = await compile(
			`${themes.join("\n")}\n@tailwind utilities;`,
		);

		// Act
		const output = compiler.build([utility]);

		// Assert
		expect(output).toContain(`.${utility} {`);
	},
);
