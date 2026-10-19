import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	readSettings,
} from "../src/settings.ts";

let scratch: string;
let home: string;
let resourcesPath: string;

const windows = process.platform === "win32";
const python = windows
	? ["payload", "python", "python.exe"]
	: ["payload", "python", "bin", "python3"];
const git = windows
	? ["payload", "git", "cmd", "git.exe"]
	: ["payload", "git", "bin", "git"];

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-settings-"));
	home = path.join(scratch, "home");
	resourcesPath = path.join(scratch, "resources");
	for (const file of [python, git]) {
		const target = path.join(resourcesPath, ...file);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, "");
	}
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function writeDefaultConfig(document: object) {
	const directory = path.join(home, "tz-ps-composer");
	mkdirSync(directory, { recursive: true });
	writeFileSync(path.join(directory, "config.json"), JSON.stringify(document));
}

test("starts the bundled Python with the bundled git, keeping what the default config sets", () => {
	// Arrange
	writeDefaultConfig({
		logging: { level: "DEBUG" },
		storage: { max_inline_series_length: 10 },
	});

	// Act
	const { backend } = readSettings({}, { resourcesPath, home });

	// Assert
	expect(backend.command).toBe(path.join(resourcesPath, ...python));
	expect(backend.args).toEqual([
		"-I",
		"-B",
		"-m",
		"tz_ps_app",
		"serve",
		"--no-open",
		"--stop-on-stdin-close",
	]);
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		logging: { level: "DEBUG" },
		storage: {
			max_inline_series_length: 10,
			git_path: path.join(resourcesPath, ...git),
		},
		http_server: { port: 0 },
	});
	expect(backend.env?.GIT_EXEC_PATH).toContain(
		path.join(resourcesPath, "payload", "git"),
	);
});

test("names no bundled git for a warehouse that is not git", () => {
	// Arrange
	writeDefaultConfig({ storage: { warehouse_kind: "NON_VERSIONED" } });

	// Act
	const { backend } = readSettings({}, { resourcesPath, home });

	// Assert
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		storage: { warehouse_kind: "NON_VERSIONED" },
		http_server: { port: 0 },
	});
	expect(backend.env?.GIT_EXEC_PATH).toBeUndefined();
});

test("runs the backend the environment names in place of the bundled one, with no bundled git", () => {
	// Act
	const { backend } = readSettings(
		{ [BACKEND_VARIABLE]: "/elsewhere/tz-ps-composer" },
		{ resourcesPath, home },
	);

	// Assert
	expect(backend.command).toBe("/elsewhere/tz-ps-composer");
	expect(backend.args).toEqual(["serve", "--no-open", "--stop-on-stdin-close"]);
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		http_server: { port: 0 },
	});
});
