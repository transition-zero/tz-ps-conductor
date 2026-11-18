import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { portFile } from "../src/port-memory.ts";
import {
	copyOldUserData,
	OLD_USER_DATA_FOLDER,
	skipOldUserData,
	throwawayUserData,
	USER_DATA_FOLDER,
} from "../src/user-data.ts";

const require = createRequire(import.meta.url);
const source = path.join(import.meta.dirname, "..", "src", "user-data.ts");
const holdLock = path.join(import.meta.dirname, "fixtures", "hold-lock.mjs");

let appData: string;
let old: string;
let current: string;
let holder: ChildProcess | undefined;
let listening: Server | undefined;
const unreadable: string[] = [];

test.beforeEach(() => {
	appData = mkdtempSync(path.join(tmpdir(), "desktop-user-data-"));
	old = path.join(appData, OLD_USER_DATA_FOLDER);
	current = path.join(appData, USER_DATA_FOLDER);
});

test.afterEach(async () => {
	if (holder !== undefined && holder.exitCode === null) {
		const exited = new Promise((resolve) => holder?.once("exit", resolve));
		holder.kill("SIGKILL");
		await exited;
	}
	holder = undefined;
	await new Promise((resolve) =>
		listening ? listening.close(resolve) : resolve(undefined),
	);
	listening = undefined;
	for (const folder of unreadable.splice(0)) {
		chmodSync(folder, 0o755);
	}
	rmSync(appData, { recursive: true, force: true, maxRetries: 5 });
});

// `/` between parts on every OS, so one expected list serves Windows too.
function files(folder: string): string[] {
	return readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => !entry.isDirectory())
		.map((entry) =>
			path
				.relative(folder, path.join(entry.parentPath, entry.name))
				.split(path.sep)
				.join("/"),
		)
		.sort();
}

function seedOldProfile(): void {
	mkdirSync(path.join(old, "Local Storage", "leveldb"), { recursive: true });
	portFile(path.join(old, "backend.json")).remember(51_234);
	writeFileSync(path.join(old, "preferences.json"), "{}");
	writeFileSync(path.join(old, "Local Storage", "leveldb", "000003.log"), "x");
}

/** Starts Electron holding the single-instance lock in the old folder, as a running old
 * app does, and lets go after `releaseAfterMs` when given. */
async function holdOldLock(releaseAfterMs?: number): Promise<void> {
	holder = spawn(
		require("electron") as string,
		[
			holdLock,
			old,
			...(releaseAfterMs === undefined ? [] : [String(releaseAfterMs)]),
		],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	let said = "";
	holder.stdout?.setEncoding("utf8");
	await new Promise<void>((resolve, reject) => {
		holder?.stdout?.on("data", (chunk: string) => {
			said += chunk;
			if (said.includes("holding")) {
				resolve();
			}
		});
		holder?.once("exit", (code) =>
			reject(new Error(`The lock holder stopped (${code}): ${said}`)),
		);
	});
}

/** An old profile large enough that a copy of it is still going when a test looks. */
function seedLargeOldProfile(): void {
	seedOldProfile();
	for (let folder = 0; folder < 40; folder++) {
		const directory = path.join(old, "IndexedDB", String(folder));
		mkdirSync(directory, { recursive: true });
		for (let file = 0; file < 250; file++) {
			writeFileSync(path.join(directory, String(file)), "x");
		}
	}
}

function copyInAnotherProcess() {
	const child = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import { copyOldUserData } from ${JSON.stringify(source)}; console.log(await copyOldUserData(${JSON.stringify(current)}));`,
		],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	let said = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		said += chunk;
	});
	let running = true;
	const exited = new Promise<string>((resolve) =>
		child.once("exit", () => {
			running = false;
			resolve(said.trim());
		}),
	);
	return { child, exited, isRunning: () => running };
}

/** The folders beside the old one, once the other process's copy has begun. */
async function untilPartial(
	copying: ReturnType<typeof copyInAnotherProcess>,
): Promise<string[]> {
	let partial: string[] = [];
	while (copying.isRunning()) {
		partial = readdirSync(appData).filter(
			(name) => name !== OLD_USER_DATA_FOLDER,
		);
		if (partial.length > 0) {
			break;
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
	return partial;
}

const needsDisplay = () =>
	test.skip(
		process.platform === "linux" && !process.env.DISPLAY && !process.env.CI,
		"Electron needs a display on Linux; run under xvfb-run",
	);

test("a first launch with only the old folder copies it, without the lock files or caches, and keeps the port", async () => {
	// Arrange
	seedOldProfile();
	for (const disposable of ["Cache", "Code Cache", "GPUCache", "Crashpad"]) {
		mkdirSync(path.join(old, disposable));
		writeFileSync(path.join(old, disposable, "data"), "x");
	}
	writeFileSync(path.join(old, "SingletonCookie"), "1");
	// What the old app leaves when it stops without cleaning up: nothing listens.
	if (process.platform === "win32") {
		writeFileSync(path.join(old, "SingletonLock"), "");
	} else {
		symlinkSync("host-1", path.join(old, "SingletonLock"));
		symlinkSync(
			path.join(appData, "gone", "SingletonSocket"),
			path.join(old, "SingletonSocket"),
		);
	}

	// Act
	const result = await copyOldUserData(current);

	// Assert
	expect(result).toBe("copied");
	expect(files(current)).toEqual([
		"Local Storage/leveldb/000003.log",
		"backend.json",
		"preferences.json",
	]);
	expect(portFile(path.join(current, "backend.json")).recall()).toBe(51_234);
	expect(readdirSync(appData).sort()).toEqual(
		[OLD_USER_DATA_FOLDER, USER_DATA_FOLDER].sort(),
	);
});

test("removes a copy a crash left part way, and copies again", async () => {
	// Arrange
	seedLargeOldProfile();
	const before = files(old);
	const copying = copyInAnotherProcess();
	const partial = await untilPartial(copying);
	copying.child.kill("SIGKILL");
	await copying.exited;
	expect(partial.length, "the copy finished before it was stopped").toBe(1);
	expect(partial).not.toContain(USER_DATA_FOLDER);
	expect(existsSync(current)).toBe(false);

	// Act
	const result = await copyOldUserData(current);

	// Assert
	expect(result).toBe("copied");
	expect(readdirSync(appData).sort()).toEqual(
		[OLD_USER_DATA_FOLDER, USER_DATA_FOLDER].sort(),
	);
	expect(files(current)).toEqual(before);
});

test("leaves a new folder that is not empty alone", async () => {
	// Arrange
	seedOldProfile();
	mkdirSync(current);
	writeFileSync(path.join(current, "preferences.json"), "{}");

	// Act
	const result = await copyOldUserData(current);

	// Assert
	expect(result).toBe("not-needed");
	expect(files(current)).toEqual(["preferences.json"]);
});

test("copies nothing once the old settings were skipped", async () => {
	// Arrange
	seedOldProfile();
	skipOldUserData(current);

	// Act
	const result = await copyOldUserData(current);

	// Assert
	expect(result).toBe("not-needed");
	expect(files(current)).not.toContain("backend.json");
});

test("fails, rather than starting without the old settings, when the old folder cannot be read", async () => {
	test.skip(
		process.platform === "win32" || process.getuid?.() === 0,
		"Needs POSIX permissions that bind this user",
	);
	// Arrange
	seedOldProfile();
	chmodSync(old, 0o000);
	unreadable.push(old);

	// Act
	const copying = copyOldUserData(current);

	// Assert
	await expect(copying).rejects.toThrow(/EACCES/);
	expect(existsSync(current)).toBe(false);
});

test("refuses while the old app holds its lock, and copies nothing", async () => {
	needsDisplay();
	// Arrange
	seedOldProfile();
	await holdOldLock();

	// Act
	const result = await copyOldUserData(current, { lockWaitMs: 1_000 });

	// Assert
	expect(result).toBe("old-app-running");
	expect(readdirSync(appData)).toEqual([OLD_USER_DATA_FOLDER]);
});

test("waits for an old app that is quitting to let go of its lock, then copies", async () => {
	needsDisplay();
	// Arrange
	seedOldProfile();
	await holdOldLock(1_000);

	// Act
	const result = await copyOldUserData(current, { lockWaitMs: 10_000 });

	// Assert
	expect(result).toBe("copied");
	expect(files(current)).toContain("backend.json");
});

test("two first launches at once leave one copy", async () => {
	// Arrange
	seedLargeOldProfile();
	const before = files(old);
	const theirs = copyInAnotherProcess();
	const partial = await untilPartial(theirs);
	expect(partial.length, "the other copy finished before this one began").toBe(
		1,
	);

	// Act
	const mine = await copyOldUserData(current);

	// Assert
	expect([mine, await theirs.exited].sort()).toEqual(["copied", "not-needed"]);
	expect(readdirSync(appData).sort()).toEqual(
		[OLD_USER_DATA_FOLDER, USER_DATA_FOLDER].sort(),
	);
	expect(files(current)).toEqual(before);
});

test("refuses when the old app's socket cannot be reached, rather than taking it as stopped", async () => {
	test.skip(
		process.platform === "win32" || process.getuid?.() === 0,
		"Needs a Unix socket and POSIX permissions that bind this user",
	);
	// Arrange
	seedOldProfile();
	const sockets = mkdtempSync(path.join(tmpdir(), "desktop-socket-"));
	const socket = path.join(sockets, "SingletonSocket");
	listening = createServer();
	await new Promise<void>((resolve) => listening?.listen(socket, resolve));
	symlinkSync("host-1", path.join(old, "SingletonLock"));
	symlinkSync(socket, path.join(old, "SingletonSocket"));
	chmodSync(sockets, 0o000);
	unreadable.push(sockets);

	// Act
	const result = await copyOldUserData(current, { lockWaitMs: 500 });

	// Assert
	expect(result).toBe("old-app-running");
	expect(existsSync(current)).toBe(false);
});

test("a refused launch's throwaway folder replaces those of launches that have stopped", () => {
	// Arrange
	const temp = path.join(appData, "temp");
	mkdirSync(temp);
	const stopped = spawnSync(process.execPath, ["-e", ""]).pid ?? 0;
	const stale = path.join(temp, `tz-ps-conductor-refused-${stopped}-abc`);
	mkdirSync(stale);
	writeFileSync(path.join(stale, "Local State"), "{}");
	const live = path.join(temp, `tz-ps-conductor-refused-${process.pid}-def`);
	mkdirSync(live);

	// Act
	const throwaway = throwawayUserData(temp);

	// Assert
	expect(existsSync(stale)).toBe(false);
	expect(existsSync(live)).toBe(true);
	expect(existsSync(throwaway)).toBe(true);
	expect(path.dirname(throwaway)).toBe(temp);
});
