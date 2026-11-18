import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { portFile } from "../src/port-memory.ts";
import {
	copyOldUserData,
	OLD_USER_DATA_FOLDER,
	skipOldUserData,
	USER_DATA_FOLDER,
} from "../src/user-data.ts";

const require = createRequire(import.meta.url);
const source = path.join(import.meta.dirname, "..", "src", "user-data.ts");
const holdLock = path.join(import.meta.dirname, "fixtures", "hold-lock.mjs");

let appData: string;
let old: string;
let current: string;
let holder: ChildProcess | undefined;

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

test("waits for the old app to quit, and refuses to copy while it does not", async () => {
	needsDisplay();
	// Arrange
	seedOldProfile();
	await holdOldLock(2_000);

	// Act
	const whileHeld = await copyOldUserData(current, { lockWaitMs: 500 });
	const copiedWhileHeld = existsSync(current);
	const afterRelease = await copyOldUserData(current, { lockWaitMs: 10_000 });

	// Assert
	expect({ whileHeld, copiedWhileHeld, afterRelease }).toEqual({
		whileHeld: "old-app-running",
		copiedWhileHeld: false,
		afterRelease: "copied",
	});
});
