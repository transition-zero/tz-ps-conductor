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
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { portFile } from "../src/port-memory.ts";
import {
	copyOldUserData,
	OLD_USER_DATA_FOLDER,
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

/** Every file under `folder`, relative to it, with `/` between parts. */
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

function deadPid(): number {
	const exited = spawnSync(process.execPath, ["-e", ""]);
	return exited.pid ?? 0;
}

function seedOldProfile(): void {
	mkdirSync(path.join(old, "Local Storage", "leveldb"), { recursive: true });
	portFile(path.join(old, "backend.json")).remember(51_234);
	writeFileSync(path.join(old, "preferences.json"), "{}");
	writeFileSync(path.join(old, "Local Storage", "leveldb", "000003.log"), "x");
}

test("a first launch with only the old folder copies it, without the Singleton files, and keeps the port", () => {
	// Arrange
	seedOldProfile();
	writeFileSync(path.join(old, "SingletonCookie"), "1");
	// A lock the old app left when it stopped: its process is gone.
	if (process.platform === "win32") {
		writeFileSync(path.join(old, "SingletonLock"), "");
	} else {
		symlinkSync(`${hostname()}-${deadPid()}`, path.join(old, "SingletonLock"));
	}

	// Act
	const result = copyOldUserData(current);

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
	for (let folder = 0; folder < 40; folder++) {
		const directory = path.join(old, "Cache", String(folder));
		mkdirSync(directory, { recursive: true });
		for (let file = 0; file < 250; file++) {
			writeFileSync(path.join(directory, String(file)), "x");
		}
	}
	const before = files(old);
	const copying = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import { copyOldUserData } from ${JSON.stringify(source)}; copyOldUserData(${JSON.stringify(current)});`,
		],
		{ stdio: "ignore" },
	);
	let running = true;
	const exited = new Promise((resolve) =>
		copying.once("exit", () => {
			running = false;
			resolve(undefined);
		}),
	);
	let partial: string[] = [];
	while (running) {
		partial = readdirSync(appData).filter(
			(name) => name !== OLD_USER_DATA_FOLDER,
		);
		if (partial.length > 0) {
			copying.kill("SIGKILL");
			break;
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
	await exited;
	expect(partial.length, "the copy finished before it was stopped").toBe(1);
	expect(partial).not.toContain(USER_DATA_FOLDER);
	expect(existsSync(current)).toBe(false);

	// Act
	const result = copyOldUserData(current);

	// Assert
	expect(result).toBe("copied");
	expect(readdirSync(appData).sort()).toEqual(
		[OLD_USER_DATA_FOLDER, USER_DATA_FOLDER].sort(),
	);
	expect(files(current)).toEqual(before);
});

test("leaves a new folder that is not empty alone", () => {
	// Arrange
	seedOldProfile();
	mkdirSync(current);
	writeFileSync(path.join(current, "preferences.json"), "{}");

	// Act
	const result = copyOldUserData(current);

	// Assert
	expect(result).toBe("not-needed");
	expect(files(current)).toEqual(["preferences.json"]);
});

test("refuses while the old app holds its lock, and copies nothing", async () => {
	test.skip(
		process.platform === "linux" && !process.env.DISPLAY && !process.env.CI,
		"Electron needs a display on Linux; run under xvfb-run",
	);
	// Arrange
	seedOldProfile();
	holder = spawn(require("electron") as string, [holdLock, old], {
		stdio: ["ignore", "pipe", "inherit"],
	});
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

	// Act
	const result = copyOldUserData(current);

	// Assert
	expect(result).toBe("old-app-running");
	expect(readdirSync(appData)).toEqual([OLD_USER_DATA_FOLDER]);
});
