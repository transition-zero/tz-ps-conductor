import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { fetchPinned, listExportedPackages } from "../scripts/payload.ts";

let cache: string;

test.beforeEach(() => {
	cache = mkdtempSync(path.join(tmpdir(), "desktop-payload-"));
});

test.afterEach(() => {
	rmSync(cache, { recursive: true, force: true });
});

test("refuses an archive whose SHA-256 is not its pin, and drops it", async () => {
	// Arrange
	const pin = {
		url: "https://example.invalid/releases/python.tar.gz",
		sha256: "0".repeat(64),
	};
	const archive = path.join(cache, "python.tar.gz");
	writeFileSync(archive, "not the pinned archive");

	// Act
	const fetched = fetchPinned(pin, cache);

	// Assert
	await expect(fetched).rejects.toThrow(/SHA-256/);
	expect(existsSync(archive)).toBe(false);
});

test("exports every member the release manifest lists", () => {
	test.skip(process.platform === "win32", "the stand-in is a shell script");
	// Arrange
	const python = path.join(cache, "python3");
	writeFileSync(
		python,
		`#!/bin/sh\n[ "$3" = --list-released ] && printf 'tz-ps-app\\r\\ntz-ps-other\\r\\n'\n`,
		{ mode: 0o755 },
	);

	// Act
	const packages = listExportedPackages(python, "backend");

	// Assert
	expect(packages).toEqual([
		"--package",
		"tz-ps-app",
		"--package",
		"tz-ps-other",
	]);
});
