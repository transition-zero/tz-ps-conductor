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
import { expect, test } from "@playwright/test";
import { LogFile, teeConsole } from "../src/desktop-log.ts";

let scratch: string;
let file: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-log-"));
	file = path.join(scratch, "logs", "desktop.log");
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

test("appends each line to the file, making its folder", () => {
	// Arrange
	const log = new LogFile(() => file);

	// Act
	log.append("first");
	log.append("second");

	// Assert
	expect(readFileSync(file, "utf8")).toBe("first\nsecond\n");
});

test("writes to the folder the getter names at each line", () => {
	// Arrange
	const moved = path.join(scratch, "moved", "desktop.log");
	let current = file;
	const log = new LogFile(() => current);
	log.append("before");

	// Act
	current = moved;
	log.append("after");

	// Assert
	expect(readFileSync(file, "utf8")).toBe("before\n");
	expect(readFileSync(moved, "utf8")).toBe("after\n");
});

test("moves the file to .1 before a line would take it past the cap, keeping one copy", () => {
	// Arrange
	const log = new LogFile(() => file, { maxBytes: 15 });

	// Act
	for (const line of ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd"]) {
		log.append(line);
	}

	// Assert
	expect(readFileSync(`${file}.1`, "utf8")).toBe("cccccccc\n");
	expect(readFileSync(file, "utf8")).toBe("dddddddd\n");
	expect(existsSync(`${file}.2`)).toBe(false);
});

test("cuts a line longer than the cap to it", () => {
	// Arrange
	const log = new LogFile(() => file, { maxBytes: 10 });
	log.append("short");

	// Act
	log.append("x".repeat(50));

	// Assert
	expect(statSync(file).size).toBe(10);
	expect(readFileSync(`${file}.1`, "utf8")).toBe("short\n");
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
	log.append("lost");
	log.append("lost too");
	rmSync(path.dirname(file));
	mkdirSync(path.dirname(file));
	log.append("kept");

	// Assert
	expect(warnings).toHaveLength(1);
	expect(warnings[0]).toContain(file);
	expect(readFileSync(file, "utf8")).toBe("kept\n");
});

test("the console still prints each line, and the file gets it with its time and level", () => {
	// Arrange
	const printed: unknown[][] = [];
	const target = {
		debug: (...args: unknown[]) => printed.push(args),
		info: (...args: unknown[]) => printed.push(args),
		log: (...args: unknown[]) => printed.push(args),
		warn: (...args: unknown[]) => printed.push(args),
		error: (...args: unknown[]) => printed.push(args),
	};
	const log = new LogFile(() => file);
	teeConsole(target, log, () => new Date("2026-12-04T09:30:00.000Z"));

	// Act
	target.log("Backend %d listening at %s", 42, "http://127.0.0.1:8000/");
	target.info("info");
	target.debug("debug");
	target.warn({ domain: "SQRLCodeSignatureErrorDomain", code: -1 });
	target.error("error");

	// Assert
	expect(printed).toEqual([
		["Backend %d listening at %s", 42, "http://127.0.0.1:8000/"],
		["info"],
		["debug"],
		[{ domain: "SQRLCodeSignatureErrorDomain", code: -1 }],
		["error"],
	]);
	expect(readFileSync(file, "utf8")).toBe(
		[
			"2026-12-04T09:30:00.000Z INFO Backend 42 listening at http://127.0.0.1:8000/",
			"2026-12-04T09:30:00.000Z INFO info",
			"2026-12-04T09:30:00.000Z DEBUG debug",
			"2026-12-04T09:30:00.000Z WARN { domain: 'SQRLCodeSignatureErrorDomain', code: -1 }",
			"2026-12-04T09:30:00.000Z ERROR error",
			"",
		].join("\n"),
	);
});
