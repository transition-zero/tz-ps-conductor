import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// Vitest hands a stylesheet imported with `?raw` back empty.
const styles = readFileSync("src/ui/styles.css", "utf8");

const components = import.meta.glob<string>(["./*.tsx", "!./*.test.tsx"], {
	query: "?raw",
	import: "default",
	eager: true,
});

const PALETTE =
	/\b[a-z-]+(?<!-tz)-(black|white|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(-\d+)?\b/g;

function offending(pattern: RegExp) {
	return Object.entries(components).flatMap(([file, source]) =>
		[...source.matchAll(pattern)].map((match) => `${file}: ${match[0]}`),
	);
}

function token(selector: string, name: string) {
	const block = styles.match(
		new RegExp(`(?:^|\\n)${selector} \\{([\\s\\S]*?)\\n\\}`),
	)?.[1];
	return block?.match(new RegExp(`\\s--${name}: ([^;]+);`))?.[1];
}

test("every component reads colour from the theme's tokens, not a palette or a literal", () => {
	// Act
	const found = [
		...offending(PALETTE),
		...offending(/#[0-9a-f]{3,8}\b|\b(?:oklch|rgba?|hsla?)\(/gi),
	];

	// Assert
	expect(found).toEqual([]);
});

test("every component reads its radius from the radius tokens", () => {
	// Act
	const found = offending(/rounded(?:-[a-z]+)?-\[(?!inherit\])[^\]]*\]/g);

	// Assert
	expect(found).toEqual([]);
});

test("every component reads its font from the font tokens", () => {
	// Act
	const found = offending(/font-\[[^\]]*\]|fontFamily/g);

	// Assert
	expect(found).toEqual([]);
});

test("the page background is a token, not a palette colour", () => {
	// Act
	const found = [...styles.matchAll(PALETTE)].map((match) => match[0]);

	// Assert
	expect(found).toEqual([]);
	expect(token(":root", "content")).toBeDefined();
	expect(token(".dark", "content")).toBeDefined();
});

test("the app's font is Figtree, bundled with the app", () => {
	// Assert
	expect(styles).toContain('@import "@fontsource-variable/figtree";');
	expect(styles).toMatch(/--font-sans: 'Figtree Variable'/);
});

// Figma variable: [token, light, dark]. The spec's token mapping table lists the same.
const FIGMA = {
	"surface/canvas": ["content", "#f5f5f4", "#121212"],
	"surface/panel": ["background", "#ffffff", "#1c1c1c"],
	"surface/raised": ["muted", "#fafaf9", "#262626"],
	"surface/hover": ["accent", "#f0efed", "#2a2a2a"],
	"border/line": ["border", "#e7e5e4", "#2e2e2e"],
	"border/line-strong": ["input", "#d6d3d1", "#444444"],
	"text/fg": ["foreground", "#1c1917", "#f7f7f7"],
	"text/fg-2": ["subtle-foreground", "#44403c", "#d0d0d0"],
	"text/muted": ["muted-foreground", "#5c5752", "#b6b6b6"],
	"text/faint": ["faint-foreground", "#706b68", "#a5a5a5"],
	"accent/accent": ["link", "#3568d6", "var(--tz-yellow)"],
	"accent/accent-hi": ["link-hover", "#2c57b6", "#ffc53d"],
	"accent/accent-hi (focus)": ["ring", "#2c57b6", "#ffc53d"],
	"accent/accent-fg": ["link-foreground", "#ffffff", "#1a1306"],
	"accent/accent-soft": ["grid-range", "#3568d617", "#ffb40524"],
	"status/pos": ["success", "#038c08", "#2fb67c"],
	"status/neg": ["destructive", "#c33717", "#f25757"],
	"status/warn": ["warning-accent", "#b8860b", "#fe8348"],
	"series/s1": ["chart-series-1", "#1f283d", "#a9bde3"],
	"series/s2": ["chart-series-2", "#3d5a8c", "#7d9ad3"],
	"series/s3": ["chart-series-3", "#5f82bf", "#5a79b8"],
	"series/s4": ["chart-series-4", "#8fadde", "#c5d5f0"],
	"series/s5": ["chart-series-5", "#2f9aa6", "#4fb6c0"],
	"button/primary-bg": ["primary", "#020d55", "var(--tz-yellow)"],
	"button/primary-fg": ["primary-foreground", "#ffffff", "#1a1306"],
	"button/primary-bg-hover": ["primary-hover", "#020a40", "#ffc53d"],
	"text/fg @ 45%": ["overlay", "#1c191773", "#f7f7f773"],
} as const;

test("every token a Figma variable names takes that variable's light and dark values", () => {
	// Act
	const found = Object.fromEntries(
		Object.entries(FIGMA).map(([variable, [name]]) => [
			variable,
			[name, token(":root", name), token(".dark", name)],
		]),
	);

	// Assert
	expect(found).toEqual(FIGMA);
});
