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
import {
	applyChanges,
	calculateSolveMemory,
	checkStorageFolder,
	DEFAULT_SETTINGS,
	expandHome,
	isOvercommitted,
	moveRetiredKeys,
	type OwnedSettings,
	readConfigSource,
	readOwnedSettings,
	saveMovedConfigFile,
	validateSettings,
	writeConfigDocument,
} from "../src/config-document.ts";
import { CONFIG_VARIABLE } from "../src/settings.ts";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const SOLVES_AT_ONCE = 2;
const A_32_GIB_MACHINE = { cpus: 8, memoryBytes: 32 * GIB };

let scratch: string;
let home: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-config-document-"));
	home = path.join(scratch, "home");
});

test.afterEach(() => {
	chmodSync(scratch, 0o700);
	rmSync(scratch, { recursive: true, force: true });
});

function defaultFile() {
	return path.join(home, "tz-ps-conductor", "config.json");
}

function writeDefaultConfig(text: string) {
	mkdirSync(path.dirname(defaultFile()), { recursive: true });
	writeFileSync(defaultFile(), text);
}

function readWritten() {
	return JSON.parse(readFileSync(defaultFile(), "utf8"));
}

function saved(document: object, changes: Partial<OwnedSettings>) {
	writeDefaultConfig(JSON.stringify(document));
	const source = readConfigSource({}, home);
	if (source.kind !== "file") {
		throw new Error(`the document was ${source.kind}`);
	}
	writeConfigDocument(source.path, applyChanges(source.document, changes));
	return readWritten();
}

test("keeps every key it does not own, and removes an owned key set back to its default", () => {
	// Act
	const written = saved(
		{
			storage: { root_path: "/data", max_inline_series_length: 10 },
			durable: { worker_concurrency: 4, storage_max_attempts: 5 },
			compute: { solve_memory_fraction: 0.5 },
			http_server: { allowed_origins: ["http://example.org"] },
		},
		{
			"durable.worker_concurrency": 1,
			"compute.solve_memory_fraction": 0.8,
			"telemetry.endpoint": "https://otel.example.org",
		},
	);

	// Assert
	expect(written).toEqual({
		storage: { root_path: "/data", max_inline_series_length: 10 },
		durable: { storage_max_attempts: 5 },
		compute: { solve_memory_unlimited: false },
		http_server: { allowed_origins: ["http://example.org"] },
		telemetry: { endpoint: "https://otel.example.org" },
	});
});

test("leaves an owned key the user did not change as the document has it, even at its default", () => {
	// Act
	const written = saved(
		{ storage: { warehouse_kind: "GIT" } },
		{ "durable.worker_concurrency": 3 },
	);

	// Assert
	expect(written).toEqual({
		storage: { warehouse_kind: "GIT" },
		durable: { worker_concurrency: 3 },
	});
});

test("writes version history turned on as GIT, from which the backend does not fall back", () => {
	// Act
	const written = saved(
		{ storage: { warehouse_kind: "NON_VERSIONED" } },
		{ "storage.warehouse_kind": "GIT" },
	);

	// Assert
	expect(written).toEqual({ storage: { warehouse_kind: "GIT" } });
});

test("removes the warehouse settings when version history is turned off", () => {
	// Act
	const written = saved(
		{
			storage: {
				warehouse_kind: "GIT",
				warehouse_settings: { git_path: "/opt/git/bin/git" },
			},
		},
		{ "storage.warehouse_kind": "NON_VERSIONED" },
	);

	// Assert
	expect(written).toEqual({ storage: { warehouse_kind: "NON_VERSIONED" } });
});

test("leaves no empty warehouse settings when the git path returns to the default", () => {
	// Act
	const written = saved(
		{ storage: { warehouse_settings: { git_path: "/opt/git/bin/git" } } },
		{ "storage.warehouse_settings.git_path": undefined },
	);

	// Assert
	expect(written).toEqual({});
});

test("keeps the other warehouse settings when the git path returns to the default", () => {
	// Act
	const written = saved(
		{
			storage: {
				warehouse_settings: { git_path: "/opt/git/bin/git", other: 1 },
			},
		},
		{ "storage.warehouse_settings.git_path": undefined },
	);

	// Assert
	expect(written).toEqual({ storage: { warehouse_settings: { other: 1 } } });
});

test("moves an old git path into the warehouse settings", () => {
	// Act
	const moved = moveRetiredKeys({
		storage: { git_path: "/opt/git", root_path: "/r" },
	});

	// Assert
	expect(moved).toEqual({
		storage: { root_path: "/r", warehouse_settings: { git_path: "/opt/git" } },
	});
});

test("keeps the other warehouse settings when it moves the git path", () => {
	// Act
	const moved = moveRetiredKeys({
		storage: { git_path: "/opt/git", warehouse_settings: { other: 1 } },
	});

	// Assert
	expect(moved).toEqual({
		storage: { warehouse_settings: { other: 1, git_path: "/opt/git" } },
	});
});

test("keeps the new git path when the document holds both", () => {
	// Act
	const moved = moveRetiredKeys({
		storage: { git_path: "/old", warehouse_settings: { git_path: "/new" } },
	});

	// Assert
	expect(moved).toEqual({
		storage: { warehouse_settings: { git_path: "/new" } },
	});
});

test("drops a null git path instead of moving it", () => {
	// Act
	const moved = moveRetiredKeys({
		storage: { warehouse_kind: "NON_VERSIONED", git_path: null },
	});

	// Assert
	expect(moved).toEqual({ storage: { warehouse_kind: "NON_VERSIONED" } });
});

test("saves the file with its old git path moved", () => {
	// Arrange
	writeDefaultConfig(JSON.stringify({ storage: { git_path: "/opt/git" } }));

	// Act
	saveMovedConfigFile({}, home);

	// Assert
	expect(readWritten()).toEqual({
		storage: { warehouse_settings: { git_path: "/opt/git" } },
	});
});

test("leaves a file that holds no old key as it was written", () => {
	// Arrange
	const text = '{"storage": {"root_path": "/r"}}';
	writeDefaultConfig(text);

	// Act
	saveMovedConfigFile({}, home);

	// Assert
	expect(readFileSync(defaultFile(), "utf8")).toBe(text);
});

test("writes no file for an inline document with an old git path", () => {
	// Arrange
	const env = {
		[CONFIG_VARIABLE]: JSON.stringify({ storage: { git_path: "/opt/git" } }),
	};

	// Act
	saveMovedConfigFile(env, home);

	// Assert
	expect(existsSync(defaultFile())).toBe(false);
});

test("leaves the git path of a kind other than GIT for the backend to report", () => {
	// Arrange
	const document = {
		storage: { warehouse_kind: "POSTGRESQL", git_path: "/opt/git" },
	};

	// Act
	const moved = moveRetiredKeys(document);

	// Assert
	expect(moved).toEqual(document);
});

test("moves the git path of a GIT warehouse", () => {
	// Act
	const moved = moveRetiredKeys({
		storage: { warehouse_kind: "GIT", git_path: "/opt/git" },
	});

	// Assert
	expect(moved).toEqual({
		storage: {
			warehouse_kind: "GIT",
			warehouse_settings: { git_path: "/opt/git" },
		},
	});
});

test("leaves warehouse settings that are not an object as they are", () => {
	// Arrange
	const document = {
		storage: { git_path: "/opt/git", warehouse_settings: "x" },
	};

	// Act
	const moved = moveRetiredKeys(document);

	// Assert
	expect(moved).toEqual(document);
});

test("leaves a document with no old git path as it is", () => {
	// Arrange
	const document = { storage: { root_path: "/r" }, other: 1 };

	// Act
	const moved = moveRetiredKeys(document);

	// Assert
	expect(moved).toEqual({ storage: { root_path: "/r" }, other: 1 });
});

test("does not change the document it is given", () => {
	// Arrange
	const document = { storage: { git_path: "/opt/git" } };

	// Act
	const moved = moveRetiredKeys(document);

	// Assert
	expect(moved).not.toBe(document);
	expect(document).toEqual({ storage: { git_path: "/opt/git" } });
});

test("reads a file with an old git path as the new shape", () => {
	// Arrange
	writeDefaultConfig(JSON.stringify({ storage: { git_path: "/opt/git" } }));

	// Act
	const source = readConfigSource({}, home);

	// Assert
	if (source.kind !== "file") {
		throw new Error(`the document was ${source.kind}`);
	}
	expect(source.document).toEqual({
		storage: { warehouse_settings: { git_path: "/opt/git" } },
	});
	expect(readOwnedSettings(source.document)).toMatchObject({
		"storage.warehouse_settings.git_path": "/opt/git",
	});
});

test("reads an inline document with an old git path as the new shape", () => {
	// Act
	const source = readConfigSource(
		{
			[CONFIG_VARIABLE]: JSON.stringify({ storage: { git_path: "/opt/git" } }),
		},
		home,
	);

	// Assert
	expect(source).toEqual({
		kind: "inline",
		document: { storage: { warehouse_settings: { git_path: "/opt/git" } } },
	});
});

test("keeps a share of memory when fewer solves or no share would derive no limit", () => {
	// Act
	const fewer = saved(
		{ durable: { worker_concurrency: 2 } },
		{ "durable.worker_concurrency": 1 },
	);
	const shareRemoved = saved(
		{ compute: { solve_memory_fraction: 0.5 } },
		{ "compute.solve_memory_fraction": 0.8 },
	);

	// Assert
	expect(fewer).toEqual({ compute: { solve_memory_unlimited: false } });
	expect(shareRemoved).toEqual({ compute: { solve_memory_unlimited: false } });
});

test("leaves no limit derived when a change keeps it", () => {
	// Act
	const written = saved({}, { "durable.max_attempts": 5 });

	// Assert
	expect(written).toEqual({ durable: { max_attempts: 5 } });
});

test("writes the new shape on the next save", () => {
	// Act
	const written = saved(
		{ storage: { git_path: "/opt/git", root_path: "/r" } },
		{ "durable.worker_concurrency": 3 },
	);

	// Assert
	expect(written).toEqual({
		storage: { root_path: "/r", warehouse_settings: { git_path: "/opt/git" } },
		durable: { worker_concurrency: 3 },
	});
});

test("removes a hand-set solve limit when asked to use a share of memory", () => {
	// Act
	const written = saved(
		{ compute: { solve_memory_limit_bytes: 8 * GIB, memory_limit_bytes: GIB } },
		{ "compute.solve_memory_limit_bytes": undefined },
	);

	// Assert
	expect(written).toEqual({
		compute: { memory_limit_bytes: GIB, solve_memory_unlimited: false },
	});
});

test("writes no limit, and a limit coming back, even at the default", () => {
	// Act
	const unlimited = saved({}, { "compute.solve_memory_unlimited": true });
	const limited = saved(
		{ compute: { solve_memory_unlimited: true } },
		{ "compute.solve_memory_unlimited": false },
	);

	// Assert
	expect(unlimited).toEqual({ compute: { solve_memory_unlimited: true } });
	expect(limited).toEqual({ compute: { solve_memory_unlimited: false } });
});

test("turns file logging off with null, and back on by removing the key", () => {
	// Arrange
	const off = saved({}, { "logging.file": null });

	// Act
	const on = saved(off, { "logging.file": undefined });

	// Assert
	expect(off).toEqual({ logging: { file: null } });
	expect(on).toEqual({});
});

test("keeps file logging off when the same save changes the log detail", () => {
	// Act
	const together = saved(
		{},
		{ "logging.file": null, "logging.file.level": "DEBUG" },
	);
	const later = saved(
		{ logging: { file: null } },
		{ "logging.file.level": "DEBUG" },
	);

	// Assert
	expect(together).toEqual({ logging: { file: null } });
	expect(later).toEqual({ logging: { file: null } });
});

test("reads the owned keys from the document, and the default for each it leaves out", () => {
	// Arrange
	writeDefaultConfig(
		JSON.stringify({
			durable: { worker_concurrency: 4 },
			logging: { file: { path: "/var/log/conductor.log", level: "DEBUG" } },
		}),
	);
	const source = readConfigSource({}, home);

	// Act
	const settings = readOwnedSettings(
		source.kind === "file" ? source.document : {},
	);

	// Assert
	expect(settings).toEqual({
		...DEFAULT_SETTINGS,
		"durable.worker_concurrency": 4,
		"compute.solve_memory_unlimited": false,
		"logging.file.level": "DEBUG",
	});
});

test("reads both Gurobi keys from the document, and neither when the section is absent", () => {
	// Act
	const present = readOwnedSettings({
		gurobi: {
			package_path: "/solvers/gurobipy",
			licence_file: "/me/gurobi.lic",
		},
	});
	const absent = readOwnedSettings({});

	// Assert
	expect(present["gurobi.package_path"]).toBe("/solvers/gurobipy");
	expect(present["gurobi.licence_file"]).toBe("/me/gurobi.lic");
	expect(absent["gurobi.package_path"]).toBeUndefined();
	expect(absent["gurobi.licence_file"]).toBeUndefined();
});

test("writes both Gurobi keys into the gurobi section", () => {
	// Act
	const written = saved(
		{ storage: { root_path: "/data" } },
		{
			"gurobi.package_path": "/solvers/gurobipy",
			"gurobi.licence_file": "/me/gurobi.lic",
		},
	);

	// Assert
	expect(written).toEqual({
		storage: { root_path: "/data" },
		gurobi: {
			package_path: "/solvers/gurobipy",
			licence_file: "/me/gurobi.lic",
		},
	});
});

test("removing both Gurobi keys removes the section, and keeps what else it holds", () => {
	// Arrange
	const both = {
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	};

	// Act
	const pruned = saved(
		{
			storage: { root_path: "/data" },
			gurobi: {
				package_path: "/solvers/gurobipy",
				licence_file: "/me/gurobi.lic",
			},
		},
		both,
	);
	const kept = saved(
		{
			gurobi: {
				package_path: "/solvers/gurobipy",
				licence_file: "/me/gurobi.lic",
				other: 1,
			},
		},
		both,
	);

	// Assert
	expect(pruned).toEqual({ storage: { root_path: "/data" } });
	expect(kept).toEqual({ gurobi: { other: 1 } });
});

test("creates a missing document at the backend's default path", () => {
	// Arrange
	const source = readConfigSource({}, home);

	// Act
	if (source.kind === "file") {
		writeConfigDocument(
			source.path,
			applyChanges(source.document, { "durable.max_attempts": 5 }),
		);
	}

	// Assert
	expect(source).toEqual({ kind: "file", path: defaultFile(), document: {} });
	expect(readWritten()).toEqual({ durable: { max_attempts: 5 } });
});

test("reads the file that the config variable names", () => {
	// Arrange
	const file = path.join(scratch, "elsewhere.json");
	writeFileSync(file, JSON.stringify({ durable: { max_attempts: 5 } }));

	// Act
	const source = readConfigSource({ [CONFIG_VARIABLE]: file }, home);

	// Assert
	expect(source).toEqual({
		kind: "file",
		path: file,
		document: { durable: { max_attempts: 5 } },
	});
});

test("reports inline JSON in the config variable as read-only", () => {
	// Act
	const source = readConfigSource(
		{ [CONFIG_VARIABLE]: '{"durable": {"max_attempts": 5}}' },
		home,
	);

	// Assert
	expect(source).toEqual({
		kind: "inline",
		document: { durable: { max_attempts: 5 } },
	});
});

test("reports a file that is not JSON as read-only, with the parse error", () => {
	// Arrange
	writeDefaultConfig("{not json");

	// Act
	const source = readConfigSource({}, home);

	// Assert
	expect(source).toEqual({
		kind: "unreadable",
		path: defaultFile(),
		error: expect.stringMatching(/JSON/),
	});
});

test("reports a file whose sections are not mappings as read-only, naming the section", () => {
	// Arrange
	writeDefaultConfig(JSON.stringify({ storage: "/data" }));

	// Act
	const source = readConfigSource({}, home);

	// Assert
	expect(source).toEqual({
		kind: "unreadable",
		path: defaultFile(),
		error: expect.stringContaining("storage"),
	});
});

for (const [machine, memoryBytes, solveBytes, queryBytes] of [
	["8 GiB machine", 8 * GIB, 4 * GIB, GIB],
	["16 GiB machine", 16 * GIB, 4_581_298_449, GIB],
	["32 GiB machine", 32 * GIB, 9_162_596_898, GIB],
	["4 GiB machine", 4 * GIB, 3_435_973_836, 858_993_459],
	["2 GiB container", 2 * GIB, 1_717_986_918, 429_496_729],
] as const) {
	test(`gives a solve the backend's default limits on a ${machine}`, () => {
		// Act
		const memory = calculateSolveMemory(
			{ memoryBytes, solves: SOLVES_AT_ONCE },
			0.8,
		);

		// Assert
		expect([memory.solveBytes, memory.queryBytes]).toEqual([
			solveBytes,
			queryBytes,
		]);
	});
}

test("leaves room for the measures backfill beside the solves", () => {
	// Act
	const memory = calculateSolveMemory(
		{ memoryBytes: 32 * GIB, solves: 1 },
		0.8,
	);

	// Assert
	expect(memory.solveBytes).toBe(Math.floor((0.8 * 32 * GIB) / 2));
});

test("warns when the solves together may use more than 80% of the memory", () => {
	// Act
	const warned = [
		calculateSolveMemory({ memoryBytes: 8 * GIB, solves: 4 }, 0.8)
			.overcommitted,
		calculateSolveMemory({ memoryBytes: 32 * GIB, solves: SOLVES_AT_ONCE }, 0.8)
			.overcommitted,
	];

	// Assert
	expect(warned).toEqual([true, false]);
});

test("warns when a small hand-set solve limit leaves the measures job no room", () => {
	// Act
	const warned = isOvercommitted({ memoryBytes: 4 * GIB, solves: 2 }, GIB);

	// Assert
	expect(warned).toBe(true);
});

test("warns when the measures limit the document sets passes 80% of the memory", () => {
	// Act
	const warned = isOvercommitted(
		{ memoryBytes: 8 * GIB, solves: 1, measuresBytes: 7 * GIB },
		2 * GIB,
	);

	// Assert
	expect(warned).toBe(true);
});

test("accepts the defaults", () => {
	// Act
	const errors = validateSettings(DEFAULT_SETTINGS, A_32_GIB_MACHINE);

	// Assert
	expect(errors).toEqual({});
});

test("refuses each owned key outside the backend's rules", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"compute.solve_memory_fraction": 0.05,
			"durable.worker_concurrency": 0,
			"durable.max_attempts": 1.5,
			"durable.backoff_seconds": -1,
			"durable.backoff_rate": 0.5,
			"logging.file.level": "LOUD",
			"telemetry.endpoint": "https://user:secret@otel.example.org", // trufflehog:ignore
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(Object.keys(errors).sort()).toEqual([
		"compute.solve_memory_fraction",
		"durable.backoff_rate",
		"durable.backoff_seconds",
		"durable.max_attempts",
		"durable.worker_concurrency",
		"logging.file.level",
		"telemetry.endpoint",
	]);
	expect(errors["telemetry.endpoint"]).not.toContain("secret");
});

test("refuses one Gurobi key without the other, on the key that is missing", () => {
	// Act
	const noLicence = validateSettings(
		{ ...DEFAULT_SETTINGS, "gurobi.package_path": "/solvers/gurobipy" },
		A_32_GIB_MACHINE,
		"linux",
	);
	const noPackage = validateSettings(
		{ ...DEFAULT_SETTINGS, "gurobi.licence_file": "/me/gurobi.lic" },
		A_32_GIB_MACHINE,
		"linux",
	);

	// Assert
	expect(Object.keys(noLicence)).toEqual(["gurobi.licence_file"]);
	expect(Object.keys(noPackage)).toEqual(["gurobi.package_path"]);
});

test("refuses a relative Gurobi path, and accepts an absolute one or one under ~", () => {
	// Act
	const relative = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"gurobi.package_path": "solvers/gurobipy",
			"gurobi.licence_file": "gurobi.lic",
		},
		A_32_GIB_MACHINE,
	);
	const absolute = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"gurobi.package_path": path.resolve("solvers", "gurobipy"),
			"gurobi.licence_file": "~/gurobi.lic",
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(Object.keys(relative).sort()).toEqual([
		"gurobi.licence_file",
		"gurobi.package_path",
	]);
	expect(absolute).toEqual({});
});

test("refuses a Gurobi path as the backend does on each platform", () => {
	// Arrange
	const check = (platform: NodeJS.Platform, ...paths: string[]) =>
		paths.map(
			(value) =>
				Object.keys(
					validateSettings(
						{
							...DEFAULT_SETTINGS,
							"gurobi.package_path": value,
							"gurobi.licence_file": "~/gurobi.lic",
						},
						A_32_GIB_MACHINE,
						platform,
					),
				).length === 0,
		);

	// Act
	const windows = check(
		"win32",
		"C:\\solvers\\gurobipy",
		"\\\\server\\share\\gurobipy",
		"~\\gurobi",
		"~/gurobi",
		"\\gurobi",
		"solvers",
	);
	const posix = check("darwin", "/solvers", "~/gurobi", "~\\gurobi", "C:\\x");

	// Assert
	expect(windows).toEqual([true, true, true, true, false, false]);
	expect(posix).toEqual([true, true, false, false]);
});

test("refuses a Gurobi path with a NUL character", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"gurobi.package_path": "/solvers/gurobi\0py",
			"gurobi.licence_file": "/me/gurobi.lic",
		},
		A_32_GIB_MACHINE,
		"linux",
	);

	// Assert
	expect(Object.keys(errors)).toEqual(["gurobi.package_path"]);
});

test("expands ~ to the home folder, and ~\\ too on Windows", () => {
	// Act
	const expanded = [
		expandHome("~\\gurobi.lic", "C:\\Users\\me", "win32"),
		expandHome("~/gurobi.lic", "C:\\Users\\me", "win32"),
		expandHome("~\\gurobi.lic", "/home/me", "linux"),
		expandHome("~/gurobi.lic", "/home/me", "linux"),
	];

	// Assert
	expect(expanded).toEqual([
		"C:\\Users\\me\\gurobi.lic",
		"C:\\Users\\me\\gurobi.lic",
		"~\\gurobi.lic",
		"/home/me/gurobi.lic",
	]);
});

test("refuses an explicit null for either Gurobi key", () => {
	// Arrange
	const settings = readOwnedSettings({
		gurobi: { package_path: null, licence_file: null },
	});

	// Act
	const errors = validateSettings(settings, A_32_GIB_MACHINE);

	// Assert
	expect(Object.keys(errors).sort()).toEqual([
		"gurobi.licence_file",
		"gurobi.package_path",
	]);
});

test("refuses usage data with no endpoint, and a git path without version history", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"telemetry.enabled": true,
			"storage.warehouse_kind": "NON_VERSIONED",
			"storage.warehouse_settings.git_path": "/opt/git/bin/git",
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(Object.keys(errors).sort()).toEqual([
		"storage.warehouse_settings.git_path",
		"telemetry.enabled",
	]);
});

test("refuses solves at once that leave a solve less than 256 MiB", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 1,
			"compute.solve_memory_unlimited": false,
		},
		{ cpus: 8, memoryBytes: 256 * MIB },
	);

	// Assert
	expect(errors["durable.worker_concurrency"]).toBeDefined();
});

test("does not refuse solves at once for memory when a solve has no limit", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 1,
			"compute.solve_memory_unlimited": true,
		},
		{ cpus: 8, memoryBytes: 256 * MIB },
	);

	// Assert
	expect(errors).toEqual({});
});

test("refuses no limit beside a hand-set solve limit, as the backend does", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 1,
			"compute.solve_memory_unlimited": true,
			"compute.solve_memory_limit_bytes": 6 * GIB,
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(Object.keys(errors)).toEqual(["compute.solve_memory_unlimited"]);
});

test("refuses no limit beside more than one solve at a time, as the backend does", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 2,
			"compute.solve_memory_unlimited": true,
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(errors).toEqual({
		"compute.solve_memory_unlimited": "No limit needs one solve at a time",
	});
});

test("refuses no limit that is not a boolean, as the backend does", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"durable.worker_concurrency": 1,
			"compute.solve_memory_unlimited": "true" as unknown as boolean,
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(errors).toEqual({
		"compute.solve_memory_unlimited": "Use true or false",
	});
});

test("accepts a new folder under one that can be written to", () => {
	// Act
	const error = checkStorageFolder(
		path.join(scratch, "new", "composer"),
		path.join(scratch, "old"),
		home,
	);

	// Assert
	expect(error).toBeUndefined();
});

test("refuses a folder inside the old one, and one the old one is inside", () => {
	// Arrange
	const old = path.join(scratch, "old");

	// Act
	const errors = [
		checkStorageFolder(path.join(old, "inner"), old, home),
		checkStorageFolder(scratch, old, home),
		checkStorageFolder("~/composer", "~/composer/old", home),
	];

	// Assert
	expect(errors.every((error) => error !== undefined)).toBe(true);
});

test("writes mcp.enabled when AI clients are on, and writes it false without dropping the import folder", () => {
	// Act
	const on = applyChanges(
		{ mcp: { import_folder: "/inbox" } },
		{ "mcp.enabled": true },
	);
	const off = applyChanges(on, { "mcp.enabled": false });

	// Assert
	expect(on).toEqual({ mcp: { import_folder: "/inbox", enabled: true } });
	expect(off).toEqual({ mcp: { import_folder: "/inbox", enabled: false } });
	expect(readOwnedSettings(on)["mcp.enabled"]).toBe(true);
	expect(readOwnedSettings(off)["mcp.enabled"]).toBe(false);
});

test("writes mcp.allow_deletes when AI agents may delete, and removes it when they may not", () => {
	// Act
	const on = applyChanges(
		{ mcp: { enabled: true } },
		{ "mcp.allow_deletes": true },
	);
	const off = applyChanges(on, { "mcp.allow_deletes": false });

	// Assert
	expect(on).toEqual({ mcp: { enabled: true, allow_deletes: true } });
	expect(off).toEqual({ mcp: { enabled: true } });
	expect(readOwnedSettings(on)["mcp.allow_deletes"]).toBe(true);
	expect(readOwnedSettings(off)["mcp.allow_deletes"]).toBe(false);
});

test("refuses an mcp.allow_deletes that is not true or false", () => {
	// Act
	const errors = validateSettings(
		{
			...DEFAULT_SETTINGS,
			"mcp.allow_deletes": "yes" as unknown as boolean,
		},
		A_32_GIB_MACHINE,
	);

	// Assert
	expect(errors).toEqual({ "mcp.allow_deletes": "Use true or false" });
});

test("keeps an explicit null for either MCP switch, and refuses it", () => {
	// Arrange
	const settings = readOwnedSettings({
		mcp: { enabled: null, allow_deletes: null },
	});

	// Act
	const errors = validateSettings(settings, A_32_GIB_MACHINE);

	// Assert
	expect(settings["mcp.enabled"]).toBeNull();
	expect(settings["mcp.allow_deletes"]).toBeNull();
	expect(errors).toEqual({
		"mcp.enabled": "Use true or false",
		"mcp.allow_deletes": "Use true or false",
	});
});

test("keeps the mcp section when AI clients are turned off", () => {
	// Act
	const off = applyChanges(
		{ mcp: { enabled: true } },
		{ "mcp.enabled": false },
	);

	// Assert
	expect(off).toEqual({ mcp: { enabled: false } });
});

test("refuses a folder that cannot be written to", () => {
	test.skip(
		process.platform === "win32",
		"Windows ignores the POSIX mode bits that make the folder read-only",
	);
	// Arrange
	const locked = path.join(scratch, "locked");
	mkdirSync(locked);
	chmodSync(locked, 0o500);

	// Act
	const errors = [
		checkStorageFolder(locked, path.join(scratch, "old"), home),
		checkStorageFolder(
			path.join(locked, "inner"),
			path.join(scratch, "old"),
			home,
		),
	];
	chmodSync(locked, 0o700);

	// Assert
	expect(errors.every((error) => error !== undefined)).toBe(true);
});
