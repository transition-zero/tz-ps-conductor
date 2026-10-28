import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CONFIG_VARIABLE, DEFAULT_SETTINGS } from "../src/config-document.ts";
import { ROOT_VARIABLE } from "../src/settings.ts";
import { SettingsController } from "../src/settings-window/controller.ts";
import {
	BackendStartError,
	RootInUseError,
	type TrialStart,
} from "../src/supervisor.ts";

const GIB = 1024 ** 3;
const MACHINE = { cpus: 8, memoryBytes: 32 * GIB };
const LISTENING: TrialStart = {
	outcome: "listening",
	backend: { url: "http://127.0.0.1:8123/", pid: 1 },
};

let scratch: string;
let home: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-settings-controller-"));
	home = path.join(scratch, "home");
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function configFile() {
	return path.join(home, "tz-ps-composer", "config.json");
}

function writeConfig(document: unknown) {
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), JSON.stringify(document));
}

function readConfig() {
	return JSON.parse(readFileSync(configFile(), "utf8"));
}

function control({
	env = {},
	runs = 0,
	trial = LISTENING,
}: {
	env?: NodeJS.ProcessEnv;
	runs?: number;
	trial?: TrialStart;
} = {}) {
	const calls: string[] = [];
	const controller = new SettingsController({
		env,
		home,
		platform: "darwin",
		machine: MACHINE,
		backend: {
			start: () => calls.push("start"),
			startTrial: async () => {
				calls.push("start trial");
				return trial;
			},
			stop: async () => {
				calls.push("stop");
			},
		},
		countRuns: async () => runs,
		onApplying: () => calls.push("applying"),
	});
	return { controller, calls };
}

test("shows the document's settings over the defaults, and the machine, from a file it may write", () => {
	// Arrange
	writeConfig({ durable: { worker_concurrency: 3 }, other: { kept: true } });
	const { controller } = control();

	// Act
	const view = controller.view();

	// Assert
	expect(view).toEqual({
		access: { kind: "file", path: configFile() },
		settings: { ...DEFAULT_SETTINGS, "durable.worker_concurrency": 3 },
		machine: MACHINE,
		storage: {
			folder: path.join(home, "tz-ps-composer"),
			defaultFolder: path.join(home, "tz-ps-composer"),
		},
		fileManager: "Finder",
	});
});

test("shows inline settings as read-only", () => {
	// Arrange
	const { controller } = control({
		env: {
			[CONFIG_VARIABLE]: JSON.stringify({ durable: { worker_concurrency: 3 } }),
		},
	});

	// Act
	const view = controller.view();

	// Assert
	expect(view.access).toEqual({ kind: "inline" });
	expect(view.settings["durable.worker_concurrency"]).toBe(3);
});

test("shows an unreadable file as read-only, with its error and the defaults", () => {
	// Arrange
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), "{ not json");
	const { controller } = control();

	// Act
	const view = controller.view();

	// Assert
	expect(view.access).toMatchObject({ kind: "unreadable", path: configFile() });
	expect(view.access.kind === "unreadable" && view.access.error).toMatch(
		/JSON/,
	);
	expect(view.settings).toEqual(DEFAULT_SETTINGS);
});

test("checks changed settings, and gives the memory each solve may use", () => {
	// Arrange
	const { controller } = control();

	// Act
	const valid = controller.check({ "durable.worker_concurrency": 4 });
	const invalid = controller.check({ "compute.solve_memory_fraction": 0.05 });

	// Assert
	expect(valid).toEqual({
		errors: {},
		solveBytes: Math.floor((0.8 * 32 * GIB) / 4),
		overcommitted: false,
	});
	expect(invalid.errors).toEqual({
		"compute.solve_memory_fraction": "Use 10% to 95%",
	});
});

test("gives a hand-set limit as the memory each solve may use", () => {
	// Arrange
	writeConfig({ compute: { solve_memory_limit_bytes: 6 * GIB } });
	const { controller } = control();

	// Act
	const kept = controller.check({});
	const shared = controller.check({
		"compute.solve_memory_limit_bytes": undefined,
	});

	// Assert
	expect(kept.solveBytes).toBe(6 * GIB);
	expect(shared.solveBytes).toBe(Math.floor((0.8 * 32 * GIB) / 2));
});

test("saves only the changed settings, then restarts the backend", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	const { controller, calls } = control();

	// Act
	const result = await controller.save(
		{ "durable.worker_concurrency": 3 },
		false,
	);

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect(readConfig()).toEqual({
		other: { kept: true },
		durable: { worker_concurrency: 3 },
	});
	expect(calls).toEqual(["applying", "stop", "start trial"]);
});

test("removes a hand-set limit when told to use a share of memory", async () => {
	// Arrange
	writeConfig({ compute: { solve_memory_limit_bytes: 6 * GIB } });
	const { controller } = control();

	// Act
	await controller.save(
		{ "compute.solve_memory_limit_bytes": undefined },
		false,
	);

	// Assert
	expect(readConfig()).toEqual({});
});

test("asks first while solves are queued or running, and restarts only when told to", async () => {
	// Arrange
	const { controller, calls } = control({ runs: 2 });

	// Act
	const asked = await controller.save(
		{ "durable.worker_concurrency": 3 },
		false,
	);
	const writtenWhenAsked = existsSync(configFile());
	const restarted = await controller.save(
		{ "durable.worker_concurrency": 3 },
		true,
	);

	// Assert
	expect(asked).toEqual({ outcome: "runs in progress", count: 2 });
	expect(writtenWhenAsked).toBe(false);
	expect(restarted).toEqual({ outcome: "applied" });
	expect(calls).toEqual(["applying", "stop", "start trial"]);
});

test("refuses a change that breaks a rule, and writes nothing", async () => {
	// Arrange
	const { controller, calls } = control();

	// Act
	const result = await controller.save(
		{ "durable.worker_concurrency": 0 },
		true,
	);

	// Assert
	expect(result).toEqual({
		outcome: "invalid",
		errors: { "durable.worker_concurrency": "Use 1 to 8" },
	});
	expect(existsSync(configFile())).toBe(false);
	expect(calls).toEqual([]);
});

test("refuses to save over inline settings", async () => {
	// Arrange
	const { controller, calls } = control({
		env: { [CONFIG_VARIABLE]: "{}" },
	});

	// Act
	const result = await controller.save(
		{ "durable.worker_concurrency": 3 },
		true,
	);

	// Assert
	expect(result).toEqual({ outcome: "read-only" });
	expect(calls).toEqual([]);
});

test("says the folder is in use when another Composer holds it", async () => {
	// Arrange
	const { controller, calls } = control({
		trial: {
			outcome: "refused",
			error: new RootInUseError("Composer is already running on /x"),
		},
	});

	// Act
	const result = await controller.save(
		{ "durable.worker_concurrency": 3 },
		true,
	);

	// Assert
	expect(result).toEqual({
		outcome: "rolled back",
		message: "That folder is in use by another Composer",
	});
	expect(calls.at(-1)).toBe("start");
});

test("gives the backend's reason when it refuses the new settings", async () => {
	// Arrange
	const { controller } = control({
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid 'compute' config"),
		},
	});

	// Act
	const result = await controller.save(
		{ "durable.worker_concurrency": 3 },
		true,
	);

	// Assert
	expect(result).toEqual({
		outcome: "rolled back",
		message: "invalid 'compute' config",
	});
});

test("shows the folder the document names, and the folder TZ_PS_COMPOSER_DESKTOP_ROOT fixes", () => {
	// Arrange
	writeConfig({ storage: { root_path: "~/elsewhere" } });
	const fixed = path.join(scratch, "fixed");

	// Act
	const named = control().controller.view().storage;
	const pinned = control({ env: { [ROOT_VARIABLE]: fixed } }).controller.view()
		.storage;

	// Assert
	expect(named).toEqual({
		folder: path.join(home, "elsewhere"),
		defaultFolder: path.join(home, "tz-ps-composer"),
	});
	expect(pinned).toEqual({
		folder: fixed,
		defaultFolder: path.join(home, "tz-ps-composer"),
		fixedBy: ROOT_VARIABLE,
	});
});

test("refuses a folder that nests with the current one, on its control, and writes nothing", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	writeConfig({ storage: { root_path: old } });
	const { controller, calls } = control();

	// Act
	const inside = controller.check({
		"storage.root_path": path.join(old, "inner"),
	});
	const around = await controller.save({ "storage.root_path": scratch }, true);

	// Assert
	expect(inside.errors).toEqual({
		"storage.root_path": "This folder is inside the current one",
	});
	expect(around).toEqual({
		outcome: "invalid",
		errors: { "storage.root_path": "The current folder is inside this one" },
	});
	expect(readConfig()).toEqual({ storage: { root_path: old } });
	expect(calls).toEqual([]);
});

test("refuses a folder that cannot be written to", async () => {
	test.skip(
		process.platform === "win32",
		"Windows ignores the POSIX mode bits that make the folder read-only",
	);
	// Arrange
	const locked = path.join(scratch, "locked");
	mkdirSync(locked);
	chmodSync(locked, 0o500);
	const { controller, calls } = control();

	// Act
	const result = await controller.save({ "storage.root_path": locked }, true);

	// Assert
	expect(result).toEqual({
		outcome: "invalid",
		errors: { "storage.root_path": "This folder cannot be written to" },
	});
	expect(calls).toEqual([]);
});

test("refuses a change of folder while TZ_PS_COMPOSER_DESKTOP_ROOT sets it", async () => {
	// Arrange
	const { controller, calls } = control({
		env: { [ROOT_VARIABLE]: path.join(scratch, "fixed") },
	});

	// Act
	const result = await controller.save(
		{ "storage.root_path": path.join(scratch, "new") },
		true,
	);

	// Assert
	expect(result).toEqual({
		outcome: "invalid",
		errors: { "storage.root_path": `Set by ${ROOT_VARIABLE}` },
	});
	expect(calls).toEqual([]);
});

test("switches the folder, moving nothing and leaving version history the user did not touch", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const project = path.join(old, "projects", "kept.json");
	mkdirSync(path.dirname(project), { recursive: true });
	writeFileSync(project, "{}");
	writeConfig({ storage: { root_path: old, warehouse_kind: "GIT" } });
	const fresh = path.join(scratch, "new");
	const { controller, calls } = control();

	// Act
	const result = await controller.save({ "storage.root_path": fresh }, false);

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect(readConfig()).toEqual({
		storage: { root_path: fresh, warehouse_kind: "GIT" },
	});
	expect(readFileSync(project, "utf8")).toBe("{}");
	expect(existsSync(fresh)).toBe(false);
	expect(calls).toEqual(["applying", "stop", "start trial"]);
});

test("a folder chosen back to the default removes it from the document", async () => {
	// Arrange
	writeConfig({ storage: { root_path: path.join(scratch, "old") } });
	const { controller } = control();

	// Act
	await controller.save(
		{ "storage.root_path": path.join(home, "tz-ps-composer") },
		false,
	);

	// Assert
	expect(readConfig()).toEqual({});
});

test("turning version history off removes the git path", async () => {
	// Arrange
	writeConfig({ storage: { git_path: "/opt/git/bin/git", other: 1 } });
	const { controller } = control();

	// Act
	const result = await controller.save(
		{ "storage.warehouse_kind": "NON_VERSIONED" },
		false,
	);

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect(readConfig()).toEqual({
		storage: { warehouse_kind: "NON_VERSIONED", other: 1 },
	});
});

test("shows a bad hand-set log level, endpoint or retry setting on its control, whatever the save changes", () => {
	// Arrange
	writeConfig({
		logging: { file: { level: "LOUD" } },
		telemetry: { endpoint: "https://otel.example.org/?token=x" },
		durable: { max_attempts: 0, backoff_seconds: -1, backoff_rate: 0.5 },
	});
	const { controller } = control();

	// Act
	const { errors } = controller.check({ "durable.worker_concurrency": 3 });

	// Assert
	expect(Object.keys(errors).sort()).toEqual([
		"durable.backoff_rate",
		"durable.backoff_seconds",
		"durable.max_attempts",
		"logging.file.level",
		"telemetry.endpoint",
	]);
});

test("log detail writes the file's level beside a hand-set path, and alone when there is none", async () => {
	// Arrange
	writeConfig({ logging: { file: { path: "/var/log/composer.log" } } });
	const { controller } = control();

	// Act
	await controller.save({ "logging.file.level": "DEBUG" }, false);
	const beside = readConfig();
	writeConfig({});
	await controller.save({ "logging.file.level": "ERROR" }, false);
	const alone = readConfig();

	// Assert
	expect(beside).toEqual({
		logging: { file: { path: "/var/log/composer.log", level: "DEBUG" } },
	});
	expect(alone).toEqual({ logging: { file: { level: "ERROR" } } });
});
