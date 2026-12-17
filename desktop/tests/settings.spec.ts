import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { pathCache } from "../src/path-cache.ts";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	ROOT_VARIABLE,
	readSettings,
	USAGE_APP_TOKEN_VARIABLE,
	USAGE_EVENTS_VARIABLE,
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
	const directory = path.join(home, "tz-ps-conductor");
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
		durable: { worker_concurrency: 1 },
		compute: { solve_memory_unlimited: true },
	});
});

test("passes the git the user's config names through untouched", () => {
	// Arrange
	writeDefaultConfig({
		storage: { warehouse_settings: { git_path: "/opt/git/bin/git" } },
	});

	// Act
	const backend = readSettings(
		{ [ROOT_VARIABLE]: "/data/composer" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		storage: {
			warehouse_settings: { git_path: "/opt/git/bin/git" },
			root_path: "/data/composer",
		},
		http_server: { port: 0 },
		durable: { worker_concurrency: 1 },
		compute: { solve_memory_unlimited: true },
	});
});

test("moves an old git path into the warehouse settings before it gives the config to the backend", () => {
	// Arrange
	writeDefaultConfig({ storage: { git_path: "/opt/git/bin/git" } });

	// Act
	const backend = readSettings(
		{ [ROOT_VARIABLE]: "/data/composer" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		storage: {
			warehouse_settings: { git_path: "/opt/git/bin/git" },
			root_path: "/data/composer",
		},
		http_server: { port: 0 },
		durable: { worker_concurrency: 1 },
		compute: { solve_memory_unlimited: true },
	});
});

test("runs the backend the environment names in place of the bundled one", () => {
	// Act
	const backend = readSettings(
		{ [BACKEND_VARIABLE]: "/elsewhere/tz-ps-conductor" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(backend.command).toBe("/elsewhere/tz-ps-conductor");
	expect(backend.args).toEqual(["serve", "--no-open", "--stop-on-stdin-close"]);
	expect(JSON.parse(backend.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		http_server: { port: 0 },
		durable: { worker_concurrency: 1 },
		compute: { solve_memory_unlimited: true },
	});
});

test("leaves a config document it cannot read for the backend to report", () => {
	// Arrange
	const missing = path.join(scratch, "missing.json");

	// Act
	const backend = readSettings(
		{ [CONFIG_VARIABLE]: missing, [ROOT_VARIABLE]: "/data/composer" },
		{ resourcesPath, home, platform },
	).backend(0);

	// Assert
	expect(backend.args).toEqual([
		"-I",
		"-B",
		"-m",
		"tz_ps_app",
		"serve",
		"--no-open",
		"--stop-on-stdin-close",
	]);
	expect(backend.env?.[CONFIG_VARIABLE]).toBe(missing);
});

test("reads the config document again at each launch", () => {
	// Arrange
	writeDefaultConfig({ durable: { worker_concurrency: 2 } });
	const { backend } = readSettings({}, { resourcesPath, home, platform });
	backend(0);
	writeDefaultConfig({ durable: { worker_concurrency: 4 } });

	// Act
	const relaunched = backend(0);

	// Assert
	expect(JSON.parse(relaunched.env?.[CONFIG_VARIABLE] ?? "")).toEqual({
		durable: { worker_concurrency: 4 },
		http_server: { port: 0 },
		compute: { solve_memory_unlimited: false },
	});
});

test("works out the log folder from the document as it is now", () => {
	// Arrange
	writeDefaultConfig({});
	const settings = readSettings({}, { resourcesPath, home, platform });
	const before = settings.logDirectory;
	writeDefaultConfig({ storage: { root_path: "~/elsewhere" } });

	// Act
	const after = settings.logDirectory;

	// Assert
	expect([before, after]).toEqual([
		path.join(home, "tz-ps-conductor", "logs"),
		path.join(home, "elsewhere", "logs"),
	]);
});

test("the log folder is the folder of a log file the document names", () => {
	// Arrange
	writeDefaultConfig({
		storage: { root_path: "~/elsewhere" },
		logging: { file: { path: "~/logs/conductor.log", level: "DEBUG" } },
	});

	// Act
	const { logDirectory } = readSettings({}, { resourcesPath, home, platform });

	// Assert
	expect(logDirectory).toBe(path.join(home, "logs"));
});

test("the desktop log is desktop.log beside the backend's, under another name when the backend's file takes it", () => {
	// Arrange
	const named = (file: string | undefined) => {
		writeDefaultConfig(
			file === undefined ? {} : { logging: { file: { path: file } } },
		);
		return readSettings({}, { resourcesPath, home, platform }).desktopLog;
	};

	// Act
	const logs = [
		named(undefined),
		named("~/logs/conductor.log"),
		named("~/logs/desktop.log"),
		named("~/logs/Desktop.log.1"),
	];

	// Assert
	expect(logs).toEqual([
		path.join(home, "tz-ps-conductor", "logs", "desktop.log"),
		path.join(home, "logs", "desktop.log"),
		path.join(home, "logs", "conductor-desktop.log"),
		path.join(home, "logs", "conductor-desktop.log"),
	]);
});

test("the desktop log keeps off the file the running backend was started with, until the next start", () => {
	// Arrange
	writeDefaultConfig({ logging: { file: { path: "~/logs/desktop.log" } } });
	const settings = readSettings({}, { resourcesPath, home, platform });
	settings.backend(0);
	writeDefaultConfig({ logging: { file: null } });

	// Act
	const whileRunning = settings.desktopLog;
	settings.backend(0);
	const afterRestart = settings.desktopLog;

	// Assert
	expect([whileRunning, afterRestart]).toEqual([
		path.join(home, "tz-ps-conductor", "logs", "conductor-desktop.log"),
		path.join(home, "tz-ps-conductor", "logs", "desktop.log"),
	]);
});

test("the desktop log takes a further name when the backend's saved and running files take both others", () => {
	// Arrange
	writeDefaultConfig({ logging: { file: { path: "~/logs/desktop.log" } } });
	const settings = readSettings({}, { resourcesPath, home, platform });
	settings.backend(0);

	// Act
	writeDefaultConfig({
		logging: { file: { path: "~/logs/conductor-desktop.log.1" } },
	});

	// Assert
	expect(settings.desktopLog).toBe(
		path.join(home, "logs", "conductor-desktop-2.log"),
	);
});

test("the desktop log keeps off a config file named as it, or as its rotated copy", () => {
	// Arrange
	const logs = path.join(home, "tz-ps-conductor", "logs");
	mkdirSync(logs, { recursive: true });
	const named = (file: string) => {
		writeFileSync(path.join(logs, file), "{}");
		return readSettings(
			{ [CONFIG_VARIABLE]: path.join(logs, file) },
			{ resourcesPath, home, platform },
		).desktopLog;
	};

	// Act
	const names = [named("desktop.log"), named("desktop.log.1")];

	// Assert
	expect(names).toEqual([
		path.join(logs, "conductor-desktop.log"),
		path.join(logs, "conductor-desktop.log"),
	]);
});

test("the desktop log keeps off a config file a link resolves to, and off a link to the config file", () => {
	// Arrange
	const elsewhere = path.join(home, "elsewhere");
	const linkedConfig = path.join(home, "linked-config");
	const linkedLog = path.join(home, "linked-log");
	for (const folder of [
		elsewhere,
		path.join(linkedConfig, "logs"),
		path.join(linkedLog, "logs"),
	]) {
		mkdirSync(folder, { recursive: true });
	}
	writeFileSync(path.join(linkedConfig, "logs", "desktop.log"), "{}");
	writeFileSync(path.join(elsewhere, "settings.json"), "{}");
	try {
		symlinkSync(
			path.join(linkedConfig, "logs", "desktop.log"),
			path.join(elsewhere, "config.json"),
		);
		symlinkSync(
			path.join(elsewhere, "settings.json"),
			path.join(linkedLog, "logs", "desktop.log"),
		);
	} catch (error) {
		test.skip(true, `No symlinks here: ${(error as Error).message}`);
	}
	const desktopLog = (root: string, config: string) =>
		readSettings(
			{ [ROOT_VARIABLE]: root, [CONFIG_VARIABLE]: config },
			{ resourcesPath, home, platform },
		).desktopLog;

	// Act
	const names = [
		desktopLog(linkedConfig, path.join(elsewhere, "config.json")),
		desktopLog(linkedLog, path.join(elsewhere, "settings.json")),
	];

	// Assert
	expect(names).toEqual([
		path.join(linkedConfig, "logs", "conductor-desktop.log"),
		path.join(linkedLog, "logs", "conductor-desktop.log"),
	]);
});

test("the desktop log keeps off a hard link to the config file", () => {
	// Arrange
	const root = path.join(home, "hard-linked");
	mkdirSync(path.join(root, "logs"), { recursive: true });
	const config = path.join(home, "settings.json");
	writeFileSync(config, "{}");
	try {
		linkSync(config, path.join(root, "logs", "desktop.log"));
	} catch (error) {
		test.skip(true, `No hard links here: ${(error as Error).message}`);
	}

	// Act
	const { desktopLog } = readSettings(
		{ [ROOT_VARIABLE]: root, [CONFIG_VARIABLE]: config },
		{ resourcesPath, home, platform },
	);

	// Assert
	expect(desktopLog).toBe(path.join(root, "logs", "conductor-desktop.log"));
});

test("starts the backend in the storage folder, which it creates and which a folder change moves", () => {
	// Arrange
	writeDefaultConfig({});
	const { backend } = readSettings({}, { resourcesPath, home, platform });
	const first = backend(0);
	writeDefaultConfig({ storage: { root_path: "~/elsewhere" } });

	// Act
	const relaunched = backend(0);

	// Assert
	expect([first.cwd, relaunched.cwd]).toEqual([
		path.join(home, "tz-ps-conductor"),
		path.join(home, "elsewhere"),
	]);
	expect(existsSync(path.join(home, "elsewhere"))).toBe(true);
});

test("the log folder of a relative log file path is under the storage folder", () => {
	// Arrange
	writeDefaultConfig({
		storage: { root_path: "~/elsewhere" },
		logging: { file: { path: "diagnostics/conductor.log", level: "DEBUG" } },
	});

	// Act
	const { logDirectory } = readSettings({}, { resourcesPath, home, platform });

	// Assert
	expect(logDirectory).toBe(path.join(home, "elsewhere", "diagnostics"));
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

	test("does not wait for a job the login shell leaves running", () => {
		// Arrange
		const shell = fakeShell(
			'PATH=/login/bin:/usr/bin:/bin; export PATH; sleep 20 & exec /bin/sh -c "$2"',
		);
		const started = Date.now();

		// Act
		const backend = readSettings(
			{ SHELL: shell, PATH: LAUNCHD_PATH },
			{ resourcesPath, home, platform: "darwin" },
		).backend(0);

		// Assert
		expect(Date.now() - started).toBeLessThan(5_000);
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

	test.describe("with a cache of the login shell's PATH", () => {
		let cacheFile: string;
		let shellLog: string;
		let gitDirectory: string;

		test.beforeEach(() => {
			cacheFile = path.join(scratch, "user-data", "login-path.json");
			shellLog = path.join(scratch, "shell.log");
			gitDirectory = path.join(scratch, "git-bin");
			mkdirSync(gitDirectory, { recursive: true });
			writeFileSync(path.join(gitDirectory, "git"), "", { mode: 0o755 });
		});

		function loginShell(loginPath: string): string {
			return fakeShell(
				`echo run >> '${shellLog}'; PATH='${loginPath}'; export PATH; exec /bin/sh -c "$2"`,
			);
		}

		function shellRuns(): number {
			return existsSync(shellLog)
				? readFileSync(shellLog, "utf8").trim().split("\n").length
				: 0;
		}

		function start(shell: string, version: string): string | undefined {
			return readSettings(
				{ SHELL: shell, PATH: LAUNCHD_PATH },
				{
					resourcesPath,
					home,
					platform: "darwin",
					loginPath: pathCache(cacheFile, version),
				},
			).backend(0).env?.PATH;
		}

		test("does not run the login shell on a second start of the same version", () => {
			// Arrange
			const shell = loginShell(`${gitDirectory}:/usr/bin:/bin`);
			start(shell, "1.0.0");

			// Act
			const loginPath = start(shell, "1.0.0");

			// Assert
			expect(loginPath).toBe(`${gitDirectory}:/usr/bin:/bin`);
			expect(shellRuns()).toBe(1);
		});

		test("reads the login shell again when the version changes", () => {
			// Arrange
			const shell = loginShell(`${gitDirectory}:/usr/bin:/bin`);
			start(shell, "1.0.0");

			// Act
			start(shell, "1.1.0");

			// Assert
			expect(shellRuns()).toBe(2);
		});

		test("reads the login shell again when the cached PATH has no git", () => {
			// Arrange
			const shell = loginShell("/nowhere/bin");
			start(shell, "1.0.0");

			// Act
			start(shell, "1.0.0");

			// Assert
			expect(shellRuns()).toBe(2);
		});

		test("ignores a cache file it cannot read", () => {
			// Arrange
			mkdirSync(path.dirname(cacheFile), { recursive: true });
			writeFileSync(cacheFile, "{not json");
			const shell = loginShell(`${gitDirectory}:/usr/bin:/bin`);

			// Act
			const loginPath = start(shell, "1.0.0");

			// Assert
			expect(loginPath).toBe(`${gitDirectory}:/usr/bin:/bin`);
			expect(shellRuns()).toBe(1);
		});

		test("does not cache the fallback PATH of a login shell that fails", () => {
			// Arrange
			const failing = fakeShell(`echo run >> '${shellLog}'; exit 1`);
			start(failing, "1.0.0");

			// Act
			start(failing, "1.0.0");

			// Assert
			expect(shellRuns()).toBe(2);
			expect(existsSync(cacheFile)).toBe(false);
		});
	});
});

test("gives the backend the app token and the switch while the user allows usage data", () => {
	// Arrange
	const usageEvents = { token: "tz-app-token", takeChoice: () => true };

	// Act
	const backend = readSettings(
		{},
		{ resourcesPath, home, platform },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.[USAGE_APP_TOKEN_VARIABLE]).toBe("tz-app-token");
	expect(backend.env?.[USAGE_EVENTS_VARIABLE]).toBe("true");
});

test("leaves no usage variable behind when the user refuses usage data", () => {
	// Arrange
	const usageEvents = { token: "tz-app-token", takeChoice: () => false };

	// Act
	const backend = readSettings(
		{
			[USAGE_APP_TOKEN_VARIABLE]: "set-by-the-shell",
			[USAGE_EVENTS_VARIABLE]: "true",
		},
		{ resourcesPath, home, platform },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.[USAGE_APP_TOKEN_VARIABLE]).toBeUndefined();
	expect(backend.env?.[USAGE_EVENTS_VARIABLE]).toBeUndefined();
});

test("takes a shell-set token away from a build with none of its own when the user refuses usage data", () => {
	// Arrange
	const usageEvents = { token: undefined, takeChoice: () => false };

	// Act
	const backend = readSettings(
		{
			[USAGE_APP_TOKEN_VARIABLE]: "set-by-the-shell",
			[USAGE_EVENTS_VARIABLE]: "true",
		},
		{ resourcesPath, home, platform },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.[USAGE_APP_TOKEN_VARIABLE]).toBeUndefined();
	expect(backend.env?.[USAGE_EVENTS_VARIABLE]).toBeUndefined();
});

test("takes a usage variable of any spelling away on Windows, where a name ignores case", () => {
	// Arrange
	const usageEvents = { token: undefined, takeChoice: () => false };

	// Act
	const backend = readSettings(
		{
			tz_ps_conductor_usage_app_token: "set-by-the-shell",
			Tz_Ps_Conductor_Usage_Events: "true",
		},
		{ resourcesPath, home, platform: "win32" },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.tz_ps_conductor_usage_app_token).toBeUndefined();
	expect(backend.env?.Tz_Ps_Conductor_Usage_Events).toBeUndefined();
});

test("keeps a usage variable of another spelling where a name is its own", () => {
	// Arrange
	const usageEvents = { token: undefined, takeChoice: () => false };

	// Act
	const backend = readSettings(
		{ tz_ps_conductor_usage_app_token: "another variable" },
		{ resourcesPath, home, platform: "linux" },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.tz_ps_conductor_usage_app_token).toBe("another variable");
});

test("adds no usage variable in a build that carries no token, such as a nightly", () => {
	// Arrange
	const usageEvents = { token: undefined, takeChoice: () => true };

	// Act
	const backend = readSettings(
		{},
		{ resourcesPath, home, platform },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.[USAGE_APP_TOKEN_VARIABLE]).toBeUndefined();
	expect(backend.env?.[USAGE_EVENTS_VARIABLE]).toBeUndefined();
});

test("keeps a hand-set token in a build that carries none, so it can be tried", () => {
	// Arrange
	const usageEvents = { token: undefined, takeChoice: () => true };

	// Act
	const backend = readSettings(
		{
			[USAGE_APP_TOKEN_VARIABLE]: "set-by-the-shell",
			[USAGE_EVENTS_VARIABLE]: "true",
		},
		{ resourcesPath, home, platform },
		usageEvents,
	).backend(0);

	// Assert
	expect(backend.env?.[USAGE_APP_TOKEN_VARIABLE]).toBe("set-by-the-shell");
	expect(backend.env?.[USAGE_EVENTS_VARIABLE]).toBe("true");
});

test("takes the choice once for each launch, so a restart applies it", () => {
	// Arrange
	const taken: string[] = [];
	let allowed = true;
	const settings = readSettings(
		{},
		{ resourcesPath, home, platform },
		{
			token: "tz-app-token",
			takeChoice: () => {
				taken.push(allowed ? "yes" : "no");
				return allowed;
			},
		},
	);

	// Act
	const before = settings.backend(0);
	allowed = false;
	const after = settings.backend(0);

	// Assert
	expect(before.env?.[USAGE_APP_TOKEN_VARIABLE]).toBe("tz-app-token");
	expect(after.env?.[USAGE_APP_TOKEN_VARIABLE]).toBeUndefined();
	expect(taken).toEqual(["yes", "no"]);
});
