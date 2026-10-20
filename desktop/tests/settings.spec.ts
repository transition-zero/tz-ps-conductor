import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	ROOT_VARIABLE,
	readSettings,
} from "../src/settings.ts";

let scratch: string;
let home: string;
let resourcesPath: string;

const windows = process.platform === "win32";
const python = windows
	? ["payload", "python", "python.exe"]
	: ["payload", "python", "bin", "python3"];
// Not macOS, so no test but the PATH ones starts a login shell.
const platform = windows ? "win32" : "linux";
const LAUNCHD_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-settings-"));
	home = path.join(scratch, "home");
	resourcesPath = path.join(scratch, "resources");
	const target = path.join(resourcesPath, ...python);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, "");
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function writeDefaultConfig(document: object) {
	const directory = path.join(home, "tz-ps-composer");
	mkdirSync(directory, { recursive: true });
	writeFileSync(path.join(directory, "config.json"), JSON.stringify(document));
}

function fakeShell(script: string): string {
	const shell = path.join(scratch, "shell");
	writeFileSync(shell, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	return shell;
}

test("starts the bundled Python, keeping what the default config sets", () => {
	// Arrange
	writeDefaultConfig({
		logging: { level: "DEBUG" },
		storage: { max_inline_series_length: 10 },
	});

	// Act
	const backend = readSettings({}, { resourcesPath, home, platform }).backend(
		0,
	);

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
		storage: { max_inline_series_length: 10 },
		http_server: { port: 0 },
	});
});

test("passes the git the user's config names through untouched", () => {
	// Arrange
	writeDefaultConfig({ storage: { git_path: "/opt/git/bin/git" } });

	// Act
	const backend = readSettings(
		{ [ROOT_VARIABLE]: "/data/composer" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		storage: { git_path: "/opt/git/bin/git", root_path: "/data/composer" },
		http_server: { port: 0 },
	});
});

test("runs the backend the environment names in place of the bundled one", () => {
	// Act
	const backend = readSettings(
		{ [BACKEND_VARIABLE]: "/elsewhere/tz-ps-composer" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(backend.command).toBe("/elsewhere/tz-ps-composer");
	expect(backend.args).toEqual(["serve", "--no-open", "--stop-on-stdin-close"]);
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		http_server: { port: 0 },
	});
});

test.describe("on macOS", () => {
	test.skip(windows, "The fake login shell is a POSIX shell script");

	test("gives the backend the login shell's PATH, not the one Finder gave the app", () => {
		// Arrange
		const shell = fakeShell(
			'PATH=/login/bin:/usr/bin:/bin; export PATH; echo "Last login: today"; exec /bin/sh -c "$2"',
		);

		// Act
		const backend = readSettings(
			{ SHELL: shell, PATH: LAUNCHD_PATH },
			{ resourcesPath, home, platform: "darwin" },
		).backend(0);

		// Assert
		expect(backend.env?.PATH).toBe("/login/bin:/usr/bin:/bin");
	});

	test("adds Homebrew's directories to the inherited PATH when the login shell fails", () => {
		// Arrange
		const shell = fakeShell("exit 1");

		// Act
		const backend = readSettings(
			{ SHELL: shell, PATH: LAUNCHD_PATH },
			{ resourcesPath, home, platform: "darwin" },
		).backend(0);

		// Assert
		expect(backend.env?.PATH).toBe(
			`${LAUNCHD_PATH}:/opt/homebrew/bin:/usr/local/bin`,
		);
	});
});
