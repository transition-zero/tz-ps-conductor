import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test("styles.css imports shadcn's utilities, which generated components use", () => {
	const css = readFileSync(join(import.meta.dirname, "ui/styles.css"), "utf8");

	expect(css).toMatch(/^@import\s+["']shadcn\/tailwind\.css["'];/m);
});
