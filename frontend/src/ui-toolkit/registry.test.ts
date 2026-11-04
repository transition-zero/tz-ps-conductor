import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const here = import.meta.dirname;

test("registry.json lists every component file", () => {
	// Arrange
	const registry = JSON.parse(
		readFileSync(join(here, "registry.json"), "utf8"),
	) as { items: { files: { path: string }[] }[] };
	const components = readdirSync(join(here, "components"))
		.filter(
			(file) =>
				file.endsWith(".tsx") &&
				!file.includes(".test.") &&
				!file.includes(".stories."),
		)
		.map((file) => `src/ui-toolkit/components/${file}`);

	// Act
	const listed = registry.items.flatMap((item) =>
		item.files.map((file) => file.path),
	);

	// Assert
	expect(listed.sort()).toEqual(components.sort());
});
