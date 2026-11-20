import { type ChildProcess, spawn, spawnSync } from "node:child_process";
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
	if (
		holder !== undefined &&
		holder.exitCode === null &&
		holder.signalCode === null
	) {
		const exited = new Promise((resolve) => holder?.once("exit", resolve));
		holder.kill("SIGKILL");
		await exited;
	}
	holder = undefined;
	rmSync(appData, { recursive: true, force: true, maxRetries: 5 });
	rmSync(releaseFile(), { force: true });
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
 * app does. */
const releaseFile = () => `${appData}-release`;

async function holdOldLock(): Promise<void> {
	holder = spawn(
		require("electron") as string,
		[holdLock, old, releaseFile()],
		{
			stdio: ["ignore", "pipe", "inherit"],
		},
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

const needsDisplay = () =>
	test.skip(
		process.platform === "linux" && !process.env.DISPLAY && !process.env.CI,
		"Electron needs a display on Linux; run under xvfb-run",
	);

test("a first launch with only the old folder copies it, without the lock files, caches or Chromium's temporary files, and keeps the port", async () => {
	// Arrange
	seedOldProfile();
	for (const disposable of ["Cache", "Code Cache", "GPUCache", "Crashpad"]) {
		mkdirSync(path.join(old, disposable));
		writeFileSync(path.join(old, disposable, "data"), "x");
	}
	writeFileSync(path.join(old, "SingletonCookie"), "1");
	// Chromium's atomic writes, which vanish when it renames them into place.
	writeFileSync(
		path.join(old, ".org.chromium.Chromium.Local State.Jpn9VI"),
		"{}",
	);
	writeFileSync(
		path.join(old, "Local Storage", ".org.chromium.Chromium.abc123"),
		"x",
	);
	writeFileSync(
		path.join(old, "Local State8e533878-9d32-4568-9290-054679d84f24.tmp"),
		"{}",
	);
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
	seedOldProfile();
	const before = files(old);
	const stopped = spawnSync(process.execPath, ["-e", ""]).pid;
	const leftover = path.join(appData, `${USER_DATA_FOLDER}.copying-${stopped}`);
	mkdirSync(path.join(leftover, "Local Storage"), { recursive: true });
	writeFileSync(path.join(leftover, "preferences.json"), "{}");
	// One whose pid this process reused: its files must not join the copy.
	const reused = path.join(
		appData,
		`${USER_DATA_FOLDER}.copying-${process.pid}`,
	);
	mkdirSync(reused);
	writeFileSync(path.join(reused, "obsolete"), "x");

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

test("refuses while the old app has its lock but no socket yet, as it does while starting", async () => {
	test.skip(process.platform === "win32", "Windows has no SingletonSocket");
	// Arrange
	seedOldProfile();
	symlinkSync("host-1", path.join(old, "SingletonLock"));

	// Act
	const result = await copyOldUserData(current, { lockWaitMs: 300 });

	// Assert
	expect(result).toBe("old-app-running");
	expect(existsSync(current)).toBe(false);
});

test("waits for the old app to quit, and refuses to copy while it does not", async () => {
	needsDisplay();
	// Arrange
	seedOldProfile();
	await holdOldLock();

	// Act
	const whileHeld = await copyOldUserData(current, { lockWaitMs: 500 });
	const copiedWhileHeld = existsSync(current);
	writeFileSync(releaseFile(), "");
	const afterRelease = await copyOldUserData(current, { lockWaitMs: 10_000 });

	// Assert
	expect({ whileHeld, copiedWhileHeld, afterRelease }).toEqual({
		whileHeld: "old-app-running",
		copiedWhileHeld: false,
		afterRelease: "copied",
	});
});
