import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { migrateDefaultRoot } from "../src/root-move.ts";
import { CONFIG_VARIABLE, ROOT_VARIABLE } from "../src/settings.ts";

const fakeBackend = {
	command: process.execPath,
	args: [path.join(import.meta.dirname, "fixtures", "fake-backend.mjs")],
};

let scratch: string;
let home: string;
let state: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-root-move-"));
	home = path.join(scratch, "home");
	state = path.join(scratch, "state");
	mkdirSync(path.join(home, "tz-ps-composer"), { recursive: true });
	mkdirSync(state);
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: home,
		FAKE_BACKEND_STATE: state,
	};
	delete env[ROOT_VARIABLE];
	delete env[CONFIG_VARIABLE];
	return { ...env, ...extra };
}

test("runs migrate-root when only the old folder exists", () => {
	// Act
	const migration = migrateDefaultRoot(fakeBackend, environment(), home);

	// Assert
	expect(migration).toBe("migrated");
	expect(existsSync(path.join(home, "tz-ps-conductor"))).toBe(true);
	expect(existsSync(path.join(home, "tz-ps-composer"))).toBe(false);
});

test("answers in-use when the backend refuses because another Conductor holds the old folder", () => {
	// Act
	const migration = migrateDefaultRoot(
		fakeBackend,
		environment({ FAKE_BACKEND_MIGRATE: "in-use" }),
		home,
	);

	// Assert
	expect(migration).toBe("in-use");
	expect(existsSync(path.join(home, "tz-ps-composer"))).toBe(true);
});

test("a migrate-root that fails another way is an error, not a refusal", () => {
	// Act
	const migration = migrateDefaultRoot(
		{ command: process.execPath, args: ["-e", "process.exit(2)"] },
		environment(),
		home,
	);

	// Assert
	expect(migration).toBeInstanceOf(Error);
	expect((migration as Error).message).toContain("exited with code 2");
});

for (const [name, arrange] of [
	[
		"no old folder exists",
		() => rmSync(path.join(home, "tz-ps-composer"), { recursive: true }),
	],
	[
		"the new folder exists too",
		() => mkdirSync(path.join(home, "tz-ps-conductor")),
	],
	[
		"TZ_PS_CONDUCTOR_DESKTOP_ROOT names the root",
		() => ({ [ROOT_VARIABLE]: "/elsewhere" }),
	],
	[
		"TZ_PS_CONDUCTOR_CONFIG names the root",
		() => ({
			[CONFIG_VARIABLE]: JSON.stringify({
				storage: { root_path: "/elsewhere" },
			}),
		}),
	],
] as const) {
	test(`starts no process when ${name}`, () => {
		// Arrange
		const extra = arrange() ?? {};

		// Act
		const migration = migrateDefaultRoot(fakeBackend, environment(extra), home);

		// Assert
		expect(migration).toBe("not-needed");
		expect(existsSync(path.join(state, "events"))).toBe(false);
	});
}

test("runs migrate-root when TZ_PS_CONDUCTOR_CONFIG names no root", () => {
	// Arrange
	const file = path.join(scratch, "config.json");
	writeFileSync(file, JSON.stringify({ durable: { worker_concurrency: 3 } }));

	// Act
	const migration = migrateDefaultRoot(
		fakeBackend,
		environment({ [CONFIG_VARIABLE]: file }),
		home,
	);

	// Assert
	expect(migration).toBe("migrated");
});
