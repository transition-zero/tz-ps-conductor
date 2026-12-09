import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { expect, test } from "@playwright/test";
import { LogFile, updaterLogger } from "../src/desktop-log.ts";
import { BackendStartError, describeFailure } from "../src/supervisor.ts";

const STAMP = /^(\S+) /;

let scratch: string;
let file: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-log-"));
	file = path.join(scratch, "logs", "desktop.log");
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function lines(at = file): string[] {
	return readFileSync(at, "utf8")
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => line.replace(STAMP, ""));
}

function printer() {
	const printed: [string, unknown][] = [];
	const print = {
		info: (message?: unknown) => printed.push(["info", message]),
		debug: (message?: unknown) => printed.push(["debug", message]),
		warn: (message?: unknown) => printed.push(["warn", message]),
		error: (message?: unknown) => printed.push(["error", message]),
	};
	return { printed, print };
}

test("appends each line after its level, making its folder", () => {
	// Arrange
	const log = new LogFile(() => file);

	// Act
	log.append("INFO", "first");
	log.append("ERROR", "second");

	// Assert
	expect(lines()).toEqual(["INFO first", "ERROR second"]);
});

test("stamps each line with the local time and its offset", () => {
	// Arrange
	const now = new Date("2026-12-04T09:15:02.123Z");
	const log = new LogFile(() => file, { now: () => now });

	// Act
	log.append("INFO", "stamped");

	// Assert
	const [stamp] = readFileSync(file, "utf8").split(" ");
	expect(stamp).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
	expect(new Date(stamp ?? "").getTime()).toBe(now.getTime());
	const offset = -now.getTimezoneOffset();
	expect(stamp?.slice(-6)).toBe(
		`${offset < 0 ? "-" : "+"}${String(Math.trunc(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`,
	);
});

test("writes to the folder the getter names at each line", () => {
	// Arrange
	const moved = path.join(scratch, "moved", "desktop.log");
	let current = file;
	const log = new LogFile(() => current);
	log.append("INFO", "before");

	// Act
	current = moved;
	log.append("INFO", "after");

	// Assert
	expect(lines(file)).toEqual(["INFO before"]);
	expect(lines(moved)).toEqual(["INFO after"]);
});

test("moves the file to .1 before a line would take it past the cap, keeping one copy", () => {
	// Arrange
	new LogFile(() => file).append("INFO", "aaaaaaaa");
	const lineBytes = statSync(file).size;
	rmSync(file);
	const log = new LogFile(() => file, { maxBytes: 2 * lineBytes - 1 });

	// Act
	for (const line of ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd"]) {
		log.append("INFO", line);
	}

	// Assert
	expect(lines(`${file}.1`)).toEqual(["INFO cccccccc"]);
	expect(lines()).toEqual(["INFO dddddddd"]);
	expect(existsSync(`${file}.2`)).toBe(false);
});

test("a file that cannot be moved aside, as a Windows lock blocks, is written past the cap", () => {
	// Arrange
	const warnings: string[] = [];
	const log = new LogFile(() => file, {
		maxBytes: 10,
		warn: (message) => warnings.push(message),
	});
	log.append("INFO", "first");
	// A folder that is not empty where the copy goes, so the move fails.
	mkdirSync(path.join(`${file}.1`, "locked"), { recursive: true });

	// Act
	log.append("INFO", "second");

	// Assert
	expect(lines()).toEqual(["INFO first", "INFO second"]);
	expect(warnings).toEqual([]);
});

test("cuts a line at 64 KiB, on a character boundary", () => {
	// Arrange
	const log = new LogFile(() => file);

	// Act
	log.append("INFO", "€".repeat(30_000));

	// Assert
	const written = readFileSync(file);
	expect(written.length).toBeLessThanOrEqual(64 * 1024);
	expect(written.length).toBeGreaterThan(64 * 1024 - 4);
	const text = written.toString("utf8");
	expect(text).not.toContain("\uFFFD");
	expect(text.endsWith("€\n")).toBe(true);
});

test("a write that fails throws nothing and is reported once, and a later write that can succeed does", () => {
	// Arrange
	const warnings: string[] = [];
	const log = new LogFile(() => file, {
		warn: (message) => warnings.push(message),
	});
	// A file where the folder should be, so the folder cannot be made.
	writeFileSync(path.dirname(file), "");

	// Act
	log.append("INFO", "lost");
	log.append("INFO", "lost too");
	rmSync(path.dirname(file));
	mkdirSync(path.dirname(file));
	log.append("INFO", "kept");

	// Assert
	expect(warnings).toHaveLength(1);
	expect(warnings[0]).toContain(file);
	expect(lines()).toEqual(["INFO kept"]);
});

test("nothing escapes a warning that fails, as on a closed stderr, or a value that cannot be formatted", () => {
	// Arrange
	const log = new LogFile(() => file, {
		warn: () => {
			throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
		},
	});
	const unprintable = {
		[inspect.custom]() {
			throw new Error("cannot be shown");
		},
	};
	writeFileSync(path.dirname(file), "");

	// Act
	const failing = () => log.append("INFO", "lost");
	const formatting = () => log.append("ERROR", unprintable);

	// Assert
	expect(failing).not.toThrow();
	expect(formatting).not.toThrow();
});

test("the updater's info, debug and native errors reach the console only, its own warnings the file too, and an error the app never sees its first line", () => {
	// Arrange
	const { printed, print } = printer();
	const logger = updaterLogger(new LogFile(() => file), print);
	const refusal = Object.assign(new Error("Code signature did not pass"), {
		domain: "SQRLCodeSignatureErrorDomain",
		code: -1,
	});

	// Act
	logger.info("Checking for update");
	logger.debug?.("Proxy server for native Squirrel.Mac is created");
	logger.warn(refusal);
	logger.warn("No authenthication info");
	logger.error(
		"Cannot download differentially, fallback to full download: Error: sha512 checksum mismatch\n    at DifferentialDownloader.download (DifferentialDownloader.js:120:13)",
	);

	// Assert
	expect(printed.map(([level]) => level)).toEqual([
		"info",
		"debug",
		"warn",
		"warn",
		"error",
	]);
	expect(lines()).toEqual([
		"WARN No authenthication info",
		"ERROR Cannot download differentially, fallback to full download: Error: sha512 checksum mismatch",
	]);
});

test("the updater's relay of an error event, which the app writes itself, reaches the console only", () => {
	// Arrange
	const { printed, print } = printer();
	const logger = updaterLogger(new LogFile(() => file), print);
	const relay = `Error: HttpError: 403 rate limit exceeded\n    at GitHubProvider.getLatestVersion (GitHubProvider.js:173:19)\nXML:\n${"<feed/>".repeat(100)}`;

	// Act
	logger.error(relay);

	// Assert
	expect(printed).toEqual([["error", relay]]);
	expect(existsSync(file)).toBe(false);
});

test("the updater's warning before a failed full download reaches the console only, and one before a delta fallback the file too", () => {
	// Arrange
	const { printed, print } = printer();
	const logger = updaterLogger(new LogFile(() => file), print);

	// Act
	logger.warn(
		"sha512 checksum mismatch after full download of tz-ps-conductor-1.3.0-win-x64.exe: the downloaded file is corrupted or the published update metadata does not match the uploaded file",
	);
	logger.warn(
		'sha512 checksum mismatch after differential download (old blockmap was read from the local cache): cached "tz-ps-conductor-1.2.0-win-x64.exe" is likely out of sync with the old blockmap',
	);

	// Assert
	expect(printed).toHaveLength(2);
	expect(lines()).toEqual([
		'WARN sha512 checksum mismatch after differential download (old blockmap was read from the local cache): cached "tz-ps-conductor-1.2.0-win-x64.exe" is likely out of sync with the old blockmap',
	]);
});

test("the updater's proxy path never reaches the file", () => {
	// Arrange
	const { print } = printer();
	const logger = updaterLogger(new LogFile(() => file), print);
	const proxyPath = `/${"0123456789abcdef".repeat(8)}.zip`;

	// Act
	logger.info(`${proxyPath} requested by Squirrel.Mac, pipe /cache/update.zip`);
	logger.warn(`${proxyPath}x requested, but not supported`);
	logger.warn(`Cannot download http://127.0.0.1:5123${proxyPath}`);

	// Assert
	const written = readFileSync(file, "utf8");
	expect(written).not.toContain("0123456789abcdef");
	expect(written).toContain("requested, but not supported");
	expect(written).toContain("Cannot download http://127.0.0.1:5123/");
});

test("a URL's query, which can hold a signed download's credentials, never reaches the file", () => {
	// Arrange
	const log = new LogFile(() => file);
	const asset =
		"https://release-assets.githubusercontent.com/github-production-release-asset/123/asset";

	// Act
	log.append("INFO", `The update failed: ${asset}?sig=SECRET&jwt=SECRET 503`);

	// Assert
	const written = readFileSync(file, "utf8");
	expect(written).not.toContain("SECRET");
	expect(lines()).toEqual([`INFO The update failed: ${asset}?… 503`]);
});

test("a query followed by a line break is cut at the break, keeping the next line", () => {
	// Arrange
	const log = new LogFile(() => file);

	// Act
	log.append("ERROR", "GET https://example.com/asset?sig=SECRET\nnext word");

	// Assert
	expect(lines()).toEqual([
		"ERROR GET https://example.com/asset?…\\nnext word",
	]);
});

test("an entry that spans lines is written as one stamped line", () => {
	// Arrange
	const log = new LogFile(() => file);

	// Act
	log.append("ERROR", "first\nsecond\r\nthird");
	log.append("INFO", "next");

	// Assert
	expect(lines()).toEqual(["ERROR first\\nsecond\\r\\nthird", "INFO next"]);
});

test("a backend start failure is written as its kind and exit, never its detail", () => {
	// Arrange
	const log = new LogFile(() => file);
	const failure = new BackendStartError(
		"validation error for StorageSettings: input_value='postgresql://u:secret@h/db'", // trufflehog:ignore
		{ code: 3, signal: null },
	);

	// Act
	log.append("ERROR", describeFailure(failure));

	// Assert
	expect(readFileSync(file, "utf8")).not.toContain("secret");
	expect(lines()).toEqual([
		"ERROR The backend failed: BackendStartError (code 3)",
	]);
});
