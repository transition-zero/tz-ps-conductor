import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	fetchPinned,
	listExportedPackages,
	trimPayload,
} from "../scripts/payload.ts";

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

test("removes the stdlib extras, and only named packages' tests and sources", () => {
	// Arrange
	const root = path.join(cache, "python");
	const library = path.join(root, "Lib");
	const sitePackages = path.join(library, "site-packages");
	const removed = [
		path.join(root, "include", "Python.h"),
		path.join(root, "tcl", "tk8.6", "tk.tcl"),
		path.join(library, "tkinter", "__init__.py"),
		path.join(library, "test", "__init__.py"),
		path.join(sitePackages, "pandas", "tests", "test_frame.py"),
		path.join(sitePackages, "scipy", "linalg", "tests", "test_basic.py"),
		path.join(
			sitePackages,
			"numpy",
			"_core",
			"include",
			"numpy",
			"ndarrayobject.h",
		),
		path.join(sitePackages, "shapely", "lib.pyx"),
		path.join(sitePackages, "xarray", "core", "dataarray.pyi"),
	];
	const kept = [
		path.join(library, "json", "__init__.py"),
		path.join(sitePackages, "pandas", "core", "frame.py"),
		path.join(sitePackages, "bottleneck", "tests", "util.py"),
		path.join(sitePackages, "pandas", "tests.py"),
		path.join(sitePackages, "psycopg_binary", "_psycopg.c"),
		path.join(sitePackages, "psycopg", "pq", "_pq_ctypes.pyi"),
		path.join(sitePackages, "pip", "__init__.py"),
		path.join(sitePackages, "shapely", "lib.cp313-win_amd64.pyd"),
	];
	for (const file of [...removed, ...kept]) {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, "");
	}
	const unlistedEmpty = path.join(sitePackages, "psycopg", "empty");
	mkdirSync(unlistedEmpty);

	// Act
	trimPayload(root, library);

	// Assert
	expect(removed.filter((file) => existsSync(file))).toEqual([]);
	expect(kept.filter((file) => !existsSync(file))).toEqual([]);
	expect(existsSync(path.join(sitePackages, "numpy", "_core", "include"))).toBe(
		false,
	);
	expect(existsSync(unlistedEmpty)).toBe(true);
});
