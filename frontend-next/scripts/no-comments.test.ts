import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "vite";
import { expect, test } from "vitest";

const frontend = join(import.meta.dirname, "..");
const DIRECTIVE = /^\s*(biome-ignore|@ts-expect-error)/;

test("no file holds a comment other than a biome-ignore or a @ts-expect-error", () => {
	const comments = globSync(["*.ts", "{src,e2e,scripts}/**/*.{ts,tsx}"], {
		cwd: frontend,
		exclude: ["src/routeTree.gen.ts"],
	}).flatMap((file) => {
		const source = readFileSync(join(frontend, file), "utf8");
		return parseSync(file, source)
			.comments.filter(({ value }) => !DIRECTIVE.test(value))
			.map(
				({ start }) => `${file}:${source.slice(0, start).split("\n").length}`,
			);
	});

	expect(comments).toEqual([]);
});
