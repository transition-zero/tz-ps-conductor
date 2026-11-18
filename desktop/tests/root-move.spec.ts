import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { migrateDefaultRoot } from "../src/root-move.ts";
import { CONFIG_VARIABLE, ROOT_VARIABLE } from "../src/settings.ts";

let scratch: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-root-move-"));
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

test("starts no move when TZ_PS_CONDUCTOR_DESKTOP_ROOT names the root", () => {
	// Arrange
	const home = path.join(scratch, "home");
	mkdirSync(path.join(home, "tz-ps-composer"), { recursive: true });
	const ran = path.join(scratch, "ran");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: home,
		[ROOT_VARIABLE]: path.join(scratch, "elsewhere"),
	};
	delete env[CONFIG_VARIABLE];

	// Act
	const migration = migrateDefaultRoot(
		{
			command: process.execPath,
			args: [
				"-e",
				`require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`,
			],
		},
		env,
		home,
		path.join(scratch, "migrate-root.log"),
	);

	// Assert
	expect(migration).toEqual({ outcome: "not-needed" });
	expect(existsSync(ran)).toBe(false);
	expect(existsSync(path.join(home, "tz-ps-composer"))).toBe(true);
});
