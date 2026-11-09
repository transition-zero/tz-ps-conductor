import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cn } from "./utils";

const DEFAULT = {
	shadow: "shadow-md",
	radius: "rounded-none",
	spacing: "h-8",
	ease: "ease-out",
	"transition-duration": "duration-100",
} as const;

const css = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");

const pairs = [
	...css.matchAll(
		/--(shadow|radius|spacing|ease|transition-duration)-([\w-]+):/g,
	),
].map(([, scale, key]) => {
	const fallback = DEFAULT[scale as keyof typeof DEFAULT];
	return `${fallback} ${fallback.split("-")[0]}-${key}`;
});
const cases = [...new Set(pairs)].map((pair) => pair.split(" "));

test("styles.css declares the scales cn must know", () => {
	expect(cases.length).toBeGreaterThan(0);
});

test.each(cases)("cn lets %s give way to %s", (fallback, custom) => {
	// Act
	const merged = cn(fallback, custom);

	// Assert
	expect(merged).toBe(custom);
});
