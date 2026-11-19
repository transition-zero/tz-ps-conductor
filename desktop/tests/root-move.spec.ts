import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CONFIG_VARIABLE } from "../src/config-document.ts";
import { migrateDefaultRoot } from "../src/root-move.ts";

let home: string;
let log: string;
let ran: string;

// Stands in for `tz-ps-conductor`: records that it ran, prints a backend-style error line
// and exits with the code it is given.
function program(code: number) {
	return {
		command: process.execPath,
		args: [
			"-e",
			`require("node:fs").writeFileSync(${JSON.stringify(ran)}, process.argv.at(-1));
			process.stderr.write("tz-ps-conductor: error: exited ${code}\\n");
			process.exit(${code});`,
		],
	};
}

test.beforeEach(() => {
	home = mkdtempSync(path.join(tmpdir(), "desktop-root-move-"));
	mkdirSync(path.join(home, "tz-ps-composer"));
	log = path.join(home, "migrate-root.log");
	ran = path.join(home, "ran");
});

test.afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

test("a move that exits 0 has migrated", () => {
	// Act
	const result = migrateDefaultRoot(program(0), {}, home, log);

	// Assert
	expect(result).toEqual({ outcome: "migrated" });
	expect(readFileSync(ran, "utf8")).toBe("migrate-root");
});

for (const [code, outcome] of [
	[2, "config-error"],
	[4, "in-use"],
	[5, "failed"],
] as const) {
	test(`a move that exits ${code} is refused as ${outcome}, with the backend's reason`, () => {
		// Act
		const result = migrateDefaultRoot(program(code), {}, home, log);

		// Assert
		expect(result).toEqual({ outcome, detail: `exited ${code}`, log });
		expect(readFileSync(log, "utf8")).toContain(`exited ${code}`);
	});
}

test("a config the variable names with a root moves nothing", () => {
	// Arrange
	const env = {
		[CONFIG_VARIABLE]: JSON.stringify({ storage: { root_path: "/elsewhere" } }),
	};

	// Act
	const result = migrateDefaultRoot(program(5), env, home, log);

	// Assert
	expect(result).toEqual({ outcome: "not-needed" });
	expect(existsSync(ran)).toBe(false);
});
