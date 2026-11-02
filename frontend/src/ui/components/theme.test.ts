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
	return block?.match(new RegExp(`--${name}: ([^;]+);`))?.[1];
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

test("in light the main action is navy and links are blue; in dark both are TZ yellow", () => {
	// Assert
	expect({
		light: [token(":root", "primary"), token(":root", "link")],
		dark: [token(".dark", "primary"), token(".dark", "link")],
	}).toEqual({
		light: ["#000a52", "#3366d4"],
		dark: ["var(--tz-yellow)", "var(--tz-yellow)"],
	});
});
