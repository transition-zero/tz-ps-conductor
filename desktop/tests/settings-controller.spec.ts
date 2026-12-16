import {
	chmodSync,
	existsSync,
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
import { CONFIG_VARIABLE, DEFAULT_SETTINGS } from "../src/config-document.ts";
import type { InstallOptions, InstallResult, WheelPin } from "../src/gurobi.ts";
import { ROOT_VARIABLE } from "../src/settings.ts";
import type { Pending, SaveResult } from "../src/settings-window/bridge.ts";
import {
	type GurobiOptions,
	SettingsController,
} from "../src/settings-window/controller.ts";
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

const POLL_MS = 5;

let scratch: string;
let home: string;
let controllers: SettingsController[];

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-settings-controller-"));
	home = path.join(scratch, "home");
	controllers = [];
});

test.afterEach(() => {
	for (const controller of controllers) {
		controller.dropPending();
	}
	rmSync(scratch, { recursive: true, force: true });
});

function configFile() {
	return path.join(home, "tz-ps-conductor", "config.json");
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
	gitInstalled = true,
	gurobi,
	offered = () => true,
	platform = process.platform,
}: {
	env?: NodeJS.ProcessEnv;
	/** Undefined while the backend is down. */
	runs?:
		| number
		| undefined
		| (() => number | undefined | Promise<number | undefined>);
	trial?: TrialStart;
	gitInstalled?: boolean;
	gurobi?: GurobiOptions;
	/** Undefined while the backend is down. */
	offered?: () => boolean | undefined;
	platform?: NodeJS.Platform;
} = {}) {
	const calls: string[] = [];
	const started: unknown[] = [];
	const pending: [Pending | undefined, SaveResult | undefined][] = [];
	const controller = new SettingsController({
		env,
		home,
		platform,
		machine: MACHINE,
		backend: {
			start: () => calls.push("start"),
			startTrial: async () => {
				calls.push("start trial");
				started.push(existsSync(configFile()) ? readConfig() : undefined);
				return trial;
			},
			stop: async () => {
				calls.push("stop");
			},
		},
		countRuns: async () => (typeof runs === "function" ? await runs() : runs),
		offersGurobi: async () => offered(),
		isGitInstalled: () => gitInstalled,
		...(gurobi === undefined ? {} : { gurobi }),
		onApplying: () => calls.push("applying"),
		onPending: (shown, result) => pending.push([shown, result]),
		backendOrigin: () => undefined,
		readServedMcp: async () => undefined,
		pollMs: POLL_MS,
	});
	controllers.push(controller);
	return { controller, calls, started, pending };
}

function polls(count: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, count * POLL_MS));
}

test("shows the document's settings over the defaults, and the machine, from a file it may write", async () => {
	// Arrange
	writeConfig({ durable: { worker_concurrency: 3 }, other: { kept: true } });
	const { controller } = control({ platform: "darwin" });

	// Act
	const view = await controller.view();

	// Assert
	expect(view).toEqual({
		access: { kind: "file", path: configFile() },
		settings: {
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 3,
			"compute.solve_memory_unlimited": false,
		},
		machine: MACHINE,
		storage: {
			folder: path.join(home, "tz-ps-conductor"),
			defaultFolder: path.join(home, "tz-ps-conductor"),
			gitFound: true,
		},
		fileManager: "Finder",
		gurobi: { kind: "unavailable" },
	});
});

test("shows inline settings as read-only", async () => {
	// Arrange
	const { controller } = control({
		env: {
			[CONFIG_VARIABLE]: JSON.stringify({ durable: { worker_concurrency: 3 } }),
		},
	});

	// Act
	const view = await controller.view();

	// Assert
	expect(view.access).toEqual({ kind: "inline" });
	expect(view.settings["durable.worker_concurrency"]).toBe(3);
});

test("shows an unreadable file as read-only, with its error and the defaults", async () => {
	// Arrange
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), "{ not json");
	const { controller } = control();

	// Act
	const view = await controller.view();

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
		solveBytes: Math.floor((0.8 * 32 * GIB) / 5),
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
		"compute.solve_memory_unlimited": false,
	});

	// Assert
	expect(kept.solveBytes).toBe(6 * GIB);
	expect(shared.solveBytes).toBe(Math.floor((0.8 * 32 * GIB) / 2));
});

test("gives no memory each solve may use when a solve has no limit", () => {
	// Arrange
	writeConfig({ durable: { worker_concurrency: 1 } });
	const { controller } = control();

	// Act
	const checked = controller.check({ "compute.solve_memory_unlimited": true });

	// Assert
	expect(checked).toEqual({
		errors: {},
		solveBytes: undefined,
		overcommitted: false,
	});
});

test("saves only the changed settings, then restarts the backend", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	const { controller, calls } = control();

	// Act
	const result = await controller.save({ "durable.worker_concurrency": 3 });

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
	await controller.save({ "compute.solve_memory_limit_bytes": undefined });

	// Assert
	expect(readConfig()).toEqual({ compute: { solve_memory_unlimited: false } });
});

test("asks first while solves are queued or running, and restarts only when told to", async () => {
	// Arrange
	const { controller, calls } = control({ runs: 2 });

	// Act
	const asked = await controller.save({ "durable.worker_concurrency": 3 });
	const writtenWhenAsked = existsSync(configFile());
	const restarted = await controller.saveNow({
		"durable.worker_concurrency": 3,
	});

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
	const result = await controller.saveNow({ "durable.worker_concurrency": 0 });

	// Assert
	expect(result).toEqual({
		outcome: "invalid",
		errors: {
			"durable.worker_concurrency": "Use 1 to 8, the number of processors",
		},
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
	const result = await controller.saveNow({ "durable.worker_concurrency": 3 });

	// Assert
	expect(result).toEqual({ outcome: "read-only" });
	expect(calls).toEqual([]);
});

test("says the folder is in use when another Conductor holds it", async () => {
	// Arrange
	const { controller, calls } = control({
		trial: {
			outcome: "refused",
			error: new RootInUseError("Conductor is already running on /x"),
		},
	});

	// Act
	const result = await controller.saveNow({ "durable.worker_concurrency": 3 });

	// Assert
	expect(result).toEqual({
		outcome: "rolled back",
		message:
			"Another Conductor is using that folder, so Conductor went back to the previous settings.",
	});
	expect(calls.at(-1)).toBe("start");
});

test("names the changed settings, in a sentence for how the server stopped, when it refuses them", async () => {
	// Arrange
	const refusing = control({
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid 'compute' config", {
				code: 3,
				signal: null,
			}),
		},
	}).controller;
	const crashing = control({
		trial: {
			outcome: "refused",
			error: new BackendStartError("Segmentation fault", {
				code: null,
				signal: "SIGSEGV",
			}),
		},
	}).controller;
	const changes = {
		"durable.worker_concurrency": 3,
		"compute.solve_memory_fraction": 0.5,
		"compute.solve_memory_limit_bytes": undefined,
	};

	// Act
	const refused = await refusing.saveNow(changes);
	const crashed = await crashing.saveNow(changes);

	// Assert
	expect([refused, crashed]).toEqual([
		{
			outcome: "rolled back",
			message:
				"The server refused the new Solves at once and Memory for all solves, so Conductor went back to the previous settings.",
		},
		{
			outcome: "rolled back",
			message:
				"The server stopped as it started with the new Solves at once and Memory for all solves, so Conductor went back to the previous settings.",
		},
	]);
});

test("shows the folder the document names, and the folder TZ_PS_CONDUCTOR_DESKTOP_ROOT fixes", async () => {
	// Arrange
	writeConfig({ storage: { root_path: "~/elsewhere" } });
	const fixed = path.join(scratch, "fixed");

	// Act
	const named = (await control().controller.view()).storage;
	const pinned = (
		await control({ env: { [ROOT_VARIABLE]: fixed } }).controller.view()
	).storage;

	// Assert
	expect(named).toEqual({
		folder: path.join(home, "elsewhere"),
		defaultFolder: path.join(home, "tz-ps-conductor"),
		gitFound: true,
	});
	expect(pinned).toEqual({
		folder: fixed,
		defaultFolder: path.join(home, "tz-ps-conductor"),
		fixedBy: ROOT_VARIABLE,
		gitFound: true,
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
	const around = await controller.saveNow({ "storage.root_path": scratch });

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
	const result = await controller.saveNow({ "storage.root_path": locked });

	// Assert
	expect(result).toEqual({
		outcome: "invalid",
		errors: { "storage.root_path": "This folder cannot be written to" },
	});
	expect(calls).toEqual([]);
});

test("refuses a change of folder while TZ_PS_CONDUCTOR_DESKTOP_ROOT sets it", async () => {
	// Arrange
	const { controller, calls } = control({
		env: { [ROOT_VARIABLE]: path.join(scratch, "fixed") },
	});

	// Act
	const result = await controller.saveNow({
		"storage.root_path": path.join(scratch, "new"),
	});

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
	const result = await controller.save({ "storage.root_path": fresh });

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
	await controller.save({
		"storage.root_path": path.join(home, "tz-ps-conductor"),
	});

	// Assert
	expect(readConfig()).toEqual({});
});

test("turning version history off removes the warehouse settings", async () => {
	// Arrange
	writeConfig({
		storage: {
			warehouse_settings: { git_path: "/opt/git/bin/git" },
			other: 1,
		},
	});
	const { controller } = control();

	// Act
	const result = await controller.save({
		"storage.warehouse_kind": "NON_VERSIONED",
	});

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
	writeConfig({ logging: { file: { path: "/var/log/conductor.log" } } });
	const { controller } = control();

	// Act
	await controller.save({ "logging.file.level": "DEBUG" });
	const beside = readConfig();
	writeConfig({});
	await controller.save({ "logging.file.level": "ERROR" });
	const alone = readConfig();

	// Assert
	expect(beside).toEqual({
		logging: { file: { path: "/var/log/conductor.log", level: "DEBUG" } },
	});
	expect(alone).toEqual({ logging: { file: { level: "ERROR" } } });
});

test("Apply when they finish writes the file, does not restart, and shows the settings waiting", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	const { controller, calls } = control({ runs: 2 });

	// Act
	const result = await controller.saveWhenFinished({
		"durable.worker_concurrency": 3,
	});
	await polls(4);

	// Assert
	const waiting = { waitingFor: "runs", count: 2 };
	expect(result).toEqual({ outcome: "waiting", pending: waiting });
	expect(readConfig()).toEqual({
		other: { kept: true },
		durable: { worker_concurrency: 3 },
	});
	expect(calls).toEqual([]);
	expect((await controller.view()).pending).toEqual(waiting);
});

test("restarts the backend once, with the new document, when no solve is queued or running", async () => {
	// Arrange
	let runs = 1;
	const { controller, calls, started, pending } = control({
		runs: () => runs,
	});
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });

	// Act
	runs = 0;

	// Assert
	await expect.poll(() => calls).toEqual(["applying", "stop", "start trial"]);
	await polls(4);
	expect(calls).toEqual(["applying", "stop", "start trial"]);
	expect(started).toEqual([{ durable: { worker_concurrency: 3 } }]);
	expect(pending.at(-1)).toEqual([undefined, { outcome: "applied" }]);
	expect((await controller.view()).pending).toBeUndefined();
});

test("a second save while waiting replaces the pending document, and one restart follows", async () => {
	// Arrange
	let runs = 1;
	const { controller, calls, started } = control({ runs: () => runs });
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });

	// Act
	await controller.saveWhenFinished({ "compute.solve_memory_fraction": 0.5 });
	runs = 0;

	// Assert
	await expect.poll(() => calls).toEqual(["applying", "stop", "start trial"]);
	await polls(4);
	expect(calls).toEqual(["applying", "stop", "start trial"]);
	expect(started).toEqual([
		{
			durable: { worker_concurrency: 3 },
			compute: { solve_memory_fraction: 0.5, solve_memory_unlimited: false },
		},
	]);
});

test("a hand edit to a key the window does not own, made while waiting, survives the restart", async () => {
	// Arrange
	let runs = 1;
	const { controller, calls, started } = control({ runs: () => runs });
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });
	writeConfig({ ...readConfig(), custom: { kept: true } });

	// Act
	runs = 0;

	// Assert
	await expect.poll(() => calls).toEqual(["applying", "stop", "start trial"]);
	expect(started).toEqual([
		{ durable: { worker_concurrency: 3 }, custom: { kept: true } },
	]);
});

test("waits for the backend while it is down, and restarts once it is up with nothing running", async () => {
	// Arrange
	let runs: number | undefined = 1;
	const { controller, calls, pending } = control({ runs: () => runs });
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });

	// Act
	runs = undefined;

	// Assert
	await expect
		.poll(async () => (await controller.view()).pending)
		.toEqual({ waitingFor: "backend" });
	expect(pending.at(-1)).toEqual([{ waitingFor: "backend" }, undefined]);
	await polls(4);
	expect(calls).toEqual([]);
	runs = 0;
	await expect.poll(() => calls).toEqual(["applying", "stop", "start trial"]);
});

test("a quit drops the pending restart", async () => {
	// Arrange
	let runs = 1;
	const { controller, calls } = control({ runs: () => runs });
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });

	// Act
	controller.dropPending();
	runs = 0;
	await polls(6);

	// Assert
	expect(calls).toEqual([]);
	expect((await controller.view()).pending).toBeUndefined();
	expect(readConfig()).toEqual({ durable: { worker_concurrency: 3 } });
});

test("a pending restart the backend refuses puts back the document from before the first save", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	let runs = 1;
	const { controller, pending } = control({
		runs: () => runs,
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid 'durable' config", {
				code: 3,
				signal: null,
			}),
		},
	});
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });
	await controller.saveWhenFinished({ "durable.max_attempts": 5 });

	// Act
	runs = 0;

	// Assert
	await expect
		.poll(() => pending.at(-1))
		.toEqual([
			undefined,
			{
				outcome: "rolled back",
				message:
					"The server refused the new Solves at once and Tries, so Conductor went back to the previous settings.",
			},
		]);
	expect(readConfig()).toEqual({ other: { kept: true } });
});

test("Save and restart while waiting restarts at once, and drops the pending restart", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	const { controller, calls } = control({
		runs: 1,
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid 'durable' config", {
				code: 3,
				signal: null,
			}),
		},
	});
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });

	// Act
	const result = await controller.saveNow({ "durable.max_attempts": 5 });
	await polls(4);

	// Assert
	expect(result).toEqual({
		outcome: "rolled back",
		message:
			"The server refused the new Solves at once and Tries, so Conductor went back to the previous settings.",
	});
	expect(readConfig()).toEqual({ other: { kept: true } });
	expect(calls).toEqual(["applying", "stop", "start trial", "start"]);
	expect((await controller.view()).pending).toBeUndefined();
});

test("a pending restart starts on the file as it stands, without writing it again", async () => {
	// Arrange
	let runs = 1;
	const { controller, calls, pending } = control({ runs: () => runs });
	await controller.saveWhenFinished({ "durable.worker_concurrency": 3 });
	mkdirSync(`${configFile()}.${process.pid}.tmp`);

	// Act
	runs = 0;

	// Assert
	await expect
		.poll(() => pending.at(-1))
		.toEqual([undefined, { outcome: "applied" }]);
	expect(calls).toEqual(["applying", "stop", "start trial"]);
});

test("leaves a hand-set count of solves above the CPU count alone unless the save changes it", async () => {
	// Arrange
	writeConfig({ durable: { worker_concurrency: 9 } });
	const { controller } = control();

	// Act
	const untouched = controller.check({ "logging.file.level": "DEBUG" });
	const saved = await controller.save({ "logging.file.level": "DEBUG" });
	const changed = controller.check({ "durable.worker_concurrency": 10 });

	// Assert
	expect(untouched.errors).toEqual({});
	expect(saved).toEqual({ outcome: "applied" });
	expect(changed.errors).toEqual({
		"durable.worker_concurrency": "Use 1 to 8, the number of processors",
	});
});

test("warns when the solves times a hand-set limit pass 80% of the memory", () => {
	// Arrange
	writeConfig({ compute: { solve_memory_limit_bytes: 8 * GIB } });
	const { controller } = control();

	// Act
	const warned = [
		controller.check({}).overcommitted,
		controller.check({ "durable.worker_concurrency": 3 }).overcommitted,
	];

	// Assert
	expect(warned).toEqual([false, true]);
});

test("asks first when the solves cannot be counted", async () => {
	// Arrange
	const { controller, calls } = control({
		runs: () => {
			throw new TypeError("fetch failed");
		},
	});

	// Act
	const result = await controller.save({ "durable.worker_concurrency": 3 });

	// Assert
	expect(result).toEqual({ outcome: "runs unknown" });
	expect(calls).toEqual([]);
});

test("refuses a git program path that is not a program, before saving", async () => {
	test.skip(
		process.platform === "win32",
		"Windows has no execute bit to take away",
	);
	// Arrange
	const program = path.join(scratch, "git");
	writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
	const notProgram = path.join(scratch, "notes.txt");
	writeFileSync(notProgram, "", { mode: 0o644 });
	const { controller, calls } = control();

	// Act
	const found = controller.check({
		"storage.warehouse_settings.git_path": program,
	});
	const missing = await controller.saveNow({
		"storage.warehouse_settings.git_path": path.join(scratch, "gti"),
	});
	const plain = controller.check({
		"storage.warehouse_settings.git_path": notProgram,
	});

	// Assert
	expect(found.errors).toEqual({});
	expect(missing).toEqual({
		outcome: "invalid",
		errors: {
			"storage.warehouse_settings.git_path": "No program at this path",
		},
	});
	expect(plain.errors).toEqual({
		"storage.warehouse_settings.git_path": "No program at this path",
	});
	expect(calls).toEqual([]);
});

test("refuses version history turned on with no git, and leaves the backend's own fallback alone", async () => {
	// Arrange
	writeConfig({ storage: { warehouse_kind: "NON_VERSIONED" } });
	const { controller } = control({ gitInstalled: false });
	const fallback = control({ gitInstalled: false }).controller;

	// Act
	const turnedOn = controller.check({ "storage.warehouse_kind": "GIT" });
	writeConfig({});
	const untouched = fallback.check({ "logging.file.level": "DEBUG" });

	// Assert
	expect(turnedOn.errors).toEqual({
		"storage.warehouse_settings.git_path":
			"Git is not installed. Install git, or choose the program.",
	});
	expect(untouched.errors).toEqual({});
	expect((await fallback.view()).storage.gitFound).toBe(false);
});

const PIN: WheelPin = {
	version: "14.0.0",
	pythonTag: "cp313",
	url: "http://127.0.0.1/gurobipy.whl",
	sizeBytes: 16_661_329,
	sha256: "0".repeat(64),
};
const PYTHON = "/payload/python/bin/python3";

function solversFolder() {
	return path.join(scratch, "userData", "solvers");
}

function gurobiFolder(name = "gurobipy-14.0.0-cp313") {
	const folder = path.join(solversFolder(), name);
	mkdirSync(folder, { recursive: true });
	return folder;
}

function licenceFile(exists = true) {
	const file = path.join(scratch, "gurobi.lic");
	if (exists) {
		writeFileSync(file, "licence");
	}
	return file;
}

function gurobiSupport(
	over: Partial<GurobiOptions> = {},
): GurobiOptions & { removed: string[] } {
	const removed: string[] = [];
	return {
		pin: PIN,
		python: PYTHON,
		solversFolder: solversFolder(),
		install: async () => ({ outcome: "installed", folder: gurobiFolder() }),
		remove: (folder) => {
			removed.push(folder);
		},
		...over,
		removed,
	};
}

function writeGurobiConfig(packagePath: string, licence: string) {
	writeConfig({
		gurobi: { package_path: packagePath, licence_file: licence },
	});
}

test("shows Gurobi as unavailable with no pin for the platform, or no payload Python", async () => {
	// Arrange
	const noPin = control({ gurobi: gurobiSupport({ pin: undefined }) });
	const noPython = control({ gurobi: gurobiSupport({ python: undefined }) });

	// Act
	const views = await Promise.all(
		[noPin, noPython].map(({ controller }) => controller.view()),
	);

	// Assert
	expect(views.map((view) => view.gurobi)).toEqual([
		{ kind: "unavailable" },
		{ kind: "unavailable" },
	]);
});

test("shows Gurobi as not added, with the pinned version, when the document has no section", async () => {
	// Arrange
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toMatchObject({
		kind: "managed",
		pinnedVersion: "14.0.0",
		installedVersion: undefined,
	});
});

test("shows the installed version, and whether the licence file is there", async () => {
	// Arrange
	writeGurobiConfig(gurobiFolder(), licenceFile());
	const present = await control({ gurobi: gurobiSupport() }).controller.view();
	rmSync(licenceFile());

	// Act
	const missing = await control({ gurobi: gurobiSupport() }).controller.view();

	// Assert
	expect(present.gurobi).toEqual({
		kind: "managed",
		pinnedVersion: "14.0.0",
		installedVersion: "14.0.0",
		offered: "yes",
		licenceFound: true,
	});
	expect(missing.gurobi).toMatchObject({
		installedVersion: "14.0.0",
		licenceFound: false,
	});
});

test("shows an installed version that is not the pinned one, for the window to offer an update", async () => {
	// Arrange
	writeGurobiConfig(gurobiFolder("gurobipy-13.0.1-cp313"), licenceFile());
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toMatchObject({
		kind: "managed",
		pinnedVersion: "14.0.0",
		installedVersion: "13.0.1",
	});
});

test("shows a package folder outside the solvers folder as hand-set", async () => {
	// Arrange
	writeGurobiConfig(
		path.join(scratch, "elsewhere", "gurobipy-14.0.0-cp313"),
		licenceFile(),
	);
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toEqual({
		kind: "hand-set",
		offered: "yes",
		licenceFound: true,
	});
});

test("recognises a folder in the solvers folder that the document reaches through a link", async () => {
	// Arrange
	const folder = gurobiFolder();
	const link = path.join(scratch, "linked");
	symlinkSync(path.dirname(folder), link, "junction");
	writeGurobiConfig(path.join(link, path.basename(folder)), licenceFile());
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toMatchObject({ kind: "managed", installedVersion: "14.0.0" });
});

test("shows the Gurobi the document names as hand-set, with no buttons to offer, when it cannot be installed", async () => {
	// Arrange
	writeGurobiConfig(gurobiFolder(), licenceFile());
	const { controller } = control({
		gurobi: gurobiSupport({ python: undefined }),
	});

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toEqual({
		kind: "hand-set",
		offered: "yes",
		licenceFound: true,
	});
});

test("shows a managed folder that no longer exists as not installed, for the window to offer Add", async () => {
	// Arrange
	writeGurobiConfig(
		path.join(solversFolder(), "gurobipy-14.0.0-cp313"),
		licenceFile(),
	);
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const { gurobi } = await controller.view();

	// Assert
	expect(gurobi).toMatchObject({
		kind: "managed",
		installedVersion: undefined,
	});
});

test("shows whether the running backend offers Gurobi, and when it does not answer", async () => {
	// Arrange
	writeGurobiConfig(gurobiFolder(), licenceFile());
	const answers = [true, false, undefined].map((answer) =>
		control({ gurobi: gurobiSupport(), offered: () => answer }),
	);

	// Act
	const views = await Promise.all(
		answers.map(({ controller }) => controller.view()),
	);

	// Assert
	expect(views.map((view) => view.gurobi)).toEqual([
		expect.objectContaining({ offered: "yes" }),
		expect.objectContaining({ offered: "no" }),
		expect.objectContaining({ offered: "unreachable" }),
	]);
});

test("shows a saved Gurobi change that waits for its restart as pending, not as the backend's answer", async () => {
	// Arrange
	const folder = gurobiFolder();
	const { controller } = control({
		gurobi: gurobiSupport(),
		offered: () => false,
		runs: 1,
	});

	// Act
	await controller.saveWhenFinished({
		"gurobi.package_path": folder,
		"gurobi.licence_file": licenceFile(),
	});

	// Assert
	expect((await controller.view()).gurobi).toMatchObject({
		installedVersion: "14.0.0",
		offered: "pending",
	});
});

test("checks a hand-set Gurobi folder only in a save that changes a Gurobi key, and still shows it as hand-set", async () => {
	// Arrange
	writeGurobiConfig("relative/gurobipy", licenceFile());
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const unrelated = await controller.save({ "durable.max_attempts": 5 });
	const licence = controller.check({ "gurobi.licence_file": licenceFile() });

	// Assert
	expect(unrelated).toEqual({ outcome: "applied" });
	expect(readConfig().durable).toEqual({ max_attempts: 5 });
	expect(licence.errors).toEqual({
		"gurobi.package_path": "Use an absolute path",
	});
	expect((await controller.view()).gurobi).toMatchObject({ kind: "hand-set" });
});

test("deletes the installed folder once a save that removes Gurobi is applied", async () => {
	// Arrange
	const folder = gurobiFolder();
	writeGurobiConfig(folder, licenceFile());
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	const result = await controller.save({
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	});

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect(readConfig()).toEqual({});
	expect(support.removed).toEqual([folder]);
});

test("keeps the installed folder when the save that removes Gurobi is rolled back", async () => {
	// Arrange
	const folder = gurobiFolder();
	writeGurobiConfig(folder, licenceFile());
	const support = gurobiSupport();
	const { controller } = control({
		gurobi: support,
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid config", {
				code: 3,
				signal: null,
			}),
		},
	});

	// Act
	const result = await controller.saveNow({
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	});

	// Assert
	expect(result).toMatchObject({ outcome: "rolled back" });
	expect(support.removed).toEqual([]);
});

test("deletes the old folder once an update is applied, and the new one is kept", async () => {
	// Arrange
	const old = gurobiFolder("gurobipy-13.0.1-cp313");
	writeGurobiConfig(old, licenceFile());
	const fresh = gurobiFolder();
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	await controller.save({ "gurobi.package_path": fresh });

	// Assert
	expect(support.removed).toEqual([old]);
	expect(readConfig().gurobi.package_path).toBe(fresh);
});

test("does not delete a folder the save still names, when Gurobi is removed and added again", async () => {
	// Arrange
	const folder = gurobiFolder();
	writeGurobiConfig(folder, licenceFile());
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	await controller.save({
		"gurobi.package_path": folder,
		"gurobi.licence_file": licenceFile(),
	});

	// Assert
	expect(support.removed).toEqual([]);
});

test("never deletes a hand-set package folder", async () => {
	// Arrange
	writeGurobiConfig(
		path.join(scratch, "elsewhere", "gurobipy-14.0.0-cp313"),
		licenceFile(),
	);
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	await controller.save({
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	});

	// Assert
	expect(support.removed).toEqual([]);
});

test("deletes the folder only after the restart that a waiting save asks for", async () => {
	// Arrange
	const folder = gurobiFolder();
	writeGurobiConfig(folder, licenceFile());
	const support = gurobiSupport();
	let runs = 1;
	const { controller } = control({ gurobi: support, runs: () => runs });

	// Act
	await controller.saveWhenFinished({
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	});
	await polls(3);
	const whileWaiting = [...support.removed];
	runs = 0;
	await polls(6);

	// Assert
	expect(whileWaiting).toEqual([]);
	expect(support.removed).toEqual([folder]);
});

test("installs the pinned wheel under the solvers folder with the payload Python, and passes progress and cancel through, starting at zero", async () => {
	// Arrange
	const seen: InstallOptions[] = [];
	const support = gurobiSupport({
		install: async (options): Promise<InstallResult> => {
			seen.push(options);
			options.onProgress?.({ receivedBytes: 5, totalBytes: 10 });
			return { outcome: "installed", folder: gurobiFolder() };
		},
	});
	const { controller } = control({ gurobi: support });
	const progress: unknown[] = [];
	const signal = new AbortController().signal;

	// Act
	const result = await controller.installGurobi(
		(shown) => progress.push(shown),
		signal,
	);

	// Assert
	expect(result).toEqual({ outcome: "installed", folder: gurobiFolder() });
	expect(seen[0]).toMatchObject({
		pin: PIN,
		python: PYTHON,
		solversFolder: solversFolder(),
		signal,
	});
	expect(progress).toEqual([
		{ receivedBytes: 0, totalBytes: PIN.sizeBytes },
		{ receivedBytes: 5, totalBytes: 10 },
	]);
});

test("refuses to install when Gurobi is unavailable", async () => {
	// Arrange
	const { controller } = control();

	// Act
	const result = await controller.installGurobi(
		() => {},
		new AbortController().signal,
	);

	// Assert
	expect(result.outcome).toBe("refused");
});

test("words the terms from the pin, rounding the download to whole megabytes", () => {
	// Arrange
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const terms = controller.gurobiTerms();

	// Assert
	expect(terms).toBe(
		"This downloads Gurobi (gurobipy 14.0.0, about 17 MB) from PyPI. Your Gurobi licence and Gurobi's terms apply.",
	);
});

test("names Gurobi in a rollback", async () => {
	// Arrange
	const { controller } = control({
		gurobi: gurobiSupport(),
		trial: {
			outcome: "refused",
			error: new BackendStartError("invalid 'gurobi' config", {
				code: 3,
				signal: null,
			}),
		},
	});

	// Act
	const result = await controller.saveNow({
		"gurobi.package_path": gurobiFolder(),
		"gurobi.licence_file": licenceFile(),
	});

	// Assert
	expect(result).toEqual({
		outcome: "rolled back",
		message:
			"The server refused the new Gurobi, so Conductor went back to the previous settings.",
	});
});

test("refuses every save while an install runs, writes nothing, and saves again once it ends", async () => {
	// Arrange
	writeConfig({ other: { kept: true } });
	let release: () => void = () => {};
	const support = gurobiSupport({
		install: () =>
			new Promise<InstallResult>((resolve) => {
				release = () =>
					resolve({ outcome: "installed", folder: gurobiFolder() });
			}),
	});
	const { controller, calls } = control({ gurobi: support });
	const changes = { "durable.worker_concurrency": 3 };
	const running = controller.installGurobi(
		() => {},
		new AbortController().signal,
	);

	// Act
	const refused = [
		await controller.save(changes),
		await controller.saveNow(changes),
		await controller.saveWhenFinished(changes),
	];
	const during = readConfig();
	release();
	await running;
	const after = await controller.save(changes);

	// Assert
	expect(refused).toEqual([
		{ outcome: "installing" },
		{ outcome: "installing" },
		{ outcome: "installing" },
	]);
	expect(during).toEqual({ other: { kept: true } });
	expect(calls).toEqual(["applying", "stop", "start trial"]);
	expect(after).toEqual({ outcome: "applied" });
});

test("updates only an installed Gurobi whose version is not the pinned one", async () => {
	// Arrange
	const seen: string[] = [];
	const support = gurobiSupport({
		install: async () => {
			seen.push("install");
			return { outcome: "installed", folder: gurobiFolder() };
		},
	});
	const signal = new AbortController().signal;
	const { controller } = control({ gurobi: support });
	const notAdded = await controller.updateGurobi(() => {}, signal);
	writeGurobiConfig(gurobiFolder(), licenceFile());
	const current = await controller.updateGurobi(() => {}, signal);
	writeGurobiConfig(gurobiFolder("gurobipy-13.0.1-cp313"), licenceFile());

	// Act
	const outdated = await controller.updateGurobi(() => {}, signal);

	// Assert
	expect([notAdded.outcome, current.outcome, outdated.outcome]).toEqual([
		"refused",
		"refused",
		"installed",
	]);
	expect(seen).toEqual(["install"]);
});

test("refuses an install while a deferred removal waits for its restart, and installs once it is applied", async () => {
	// Arrange
	const folder = gurobiFolder();
	writeGurobiConfig(folder, licenceFile());
	const support = gurobiSupport();
	const installs: string[] = [];
	support.install = async () => {
		installs.push("install");
		return { outcome: "installed", folder: gurobiFolder() };
	};
	let runs = 1;
	const { controller } = control({ gurobi: support, runs: () => runs });
	await controller.saveWhenFinished({
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	});
	const signal = new AbortController().signal;

	// Act
	const refused = await controller.installGurobi(() => {}, signal);
	const view = (await controller.view()).gurobi;
	runs = 0;
	await polls(6);
	const afterwards = await controller.installGurobi(() => {}, signal);

	// Assert
	expect(refused).toEqual({
		outcome: "refused",
		message: "Apply the waiting change first",
	});
	expect(view).toMatchObject({ kind: "managed", applyFirst: true });
	expect(installs).toEqual(["install"]);
	expect(afterwards.outcome).toBe("installed");
	expect((await controller.view()).gurobi).not.toHaveProperty("applyFirst");
});

test("refuses an install while a save is in progress", async () => {
	// Arrange
	writeConfig({});
	let release: () => void = () => {};
	const counting = new Promise<number>((resolve) => {
		release = () => resolve(0);
	});
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support, runs: () => counting });
	const saving = controller.save({ "durable.worker_concurrency": 3 });

	// Act
	const refused = await controller.installGurobi(
		() => {},
		new AbortController().signal,
	);
	release();
	await saving;
	const after = await controller.installGurobi(
		() => {},
		new AbortController().signal,
	);

	// Assert
	expect(refused.outcome).toBe("refused");
	expect(after.outcome).toBe("installed");
});

test("refuses a licence file inside the solvers folder, which an install or a removal deletes", async () => {
	// Arrange
	const folder = gurobiFolder();
	const inside = path.join(folder, "gurobi.lic");
	writeFileSync(inside, "licence");
	writeConfig({});
	const { controller } = control({ gurobi: gurobiSupport() });
	const changes = {
		"gurobi.package_path": folder,
		"gurobi.licence_file": inside,
	};

	// Act
	const checked = controller.check(changes);
	const saved = await controller.save(changes);

	// Assert
	expect(checked.errors["gurobi.licence_file"]).toBe(
		"Keep the licence file outside Conductor's Gurobi folder",
	);
	expect(saved).toMatchObject({ outcome: "invalid" });
	expect(readConfig()).toEqual({});
});

test("names a licence file inside the solvers folder as refused, and one outside as allowed", () => {
	// Arrange
	const inside = path.join(gurobiFolder(), "gurobi.lic");
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const refused = controller.gurobiLicenceError(inside);
	const allowed = controller.gurobiLicenceError(licenceFile());

	// Assert
	expect(refused).toBe(
		"Keep the licence file outside Conductor's Gurobi folder",
	);
	expect(allowed).toBeUndefined();
});

test("refuses a licence file under missing folders reached through a link to the solvers folder", () => {
	// Arrange
	gurobiFolder();
	const alias = path.join(scratch, "alias");
	symlinkSync(solversFolder(), alias, "junction");
	const { controller } = control({ gurobi: gurobiSupport() });

	// Act
	const refused = controller.gurobiLicenceError(
		path.join(alias, "missing", "deeper", "gurobi.lic"),
	);

	// Assert
	expect(refused).toBe(
		"Keep the licence file outside Conductor's Gurobi folder",
	);
});

test("does not delete an obsolete folder that holds the package folder the save names", async () => {
	// Arrange
	const old = gurobiFolder("gurobipy-13.0.1-cp313");
	writeGurobiConfig(old, licenceFile());
	const vendored = path.join(old, "vendor");
	mkdirSync(vendored);
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	await controller.save({ "gurobi.package_path": vendored });

	// Assert
	expect(support.removed).toEqual([]);
	expect(readConfig().gurobi.package_path).toBe(vendored);
});

test("does not delete an obsolete folder that holds a package folder whose name starts with two dots", async () => {
	// Arrange
	const old = gurobiFolder("gurobipy-13.0.1-cp313");
	writeGurobiConfig(old, licenceFile());
	const vendored = path.join(old, "..vendor");
	mkdirSync(vendored);
	const support = gurobiSupport();
	const { controller } = control({ gurobi: support });

	// Act
	await controller.save({ "gurobi.package_path": vendored });

	// Assert
	expect(support.removed).toEqual([]);
	expect(readConfig().gurobi.package_path).toBe(vendored);
});

test("refuses a licence file inside a folder whose name starts with two dots", async () => {
	// Arrange
	const { controller } = control({ gurobi: gurobiSupport() });
	const dotted = path.join(solversFolder(), "..vendor");
	mkdirSync(dotted, { recursive: true });

	// Act
	const refused = controller.gurobiLicenceError(
		path.join(dotted, "gurobi.lic"),
	);

	// Assert
	expect(refused).toBe(
		"Keep the licence file outside Conductor's Gurobi folder",
	);
});
