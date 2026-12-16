import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	type AppLayout,
	buildNotices,
	readAsar,
	readManifest,
} from "../scripts/third-party-notices.ts";

// electron-builder's own asar writer, so the fixture is an archive as it packs one.
const desktop = createRequire(import.meta.url);
const asar = createRequire(
	createRequire(desktop.resolve("electron-builder")).resolve("app-builder-lib"),
)("@electron/asar") as {
	createPackageWithOptions(
		source: string,
		destination: string,
		options: { unpack?: string },
	): Promise<unknown>;
};

const manifest = readManifest();
let work: string;

test.beforeEach(() => {
	work = mkdtempSync(path.join(tmpdir(), "desktop-notices-"));
});

test.afterEach(() => {
	rmSync(work, { recursive: true, force: true });
});

function writeFiles(root: string, files: Record<string, string>): void {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		writeFileSync(path.join(root, name), text);
	}
}

const packageJson = (name: string, version: string): string =>
	JSON.stringify({ name, version, license: "MIT" });

async function packApp(
	files: Record<string, string>,
	overrides: Partial<AppLayout> = {},
): Promise<AppLayout> {
	const source = path.join(work, "app");
	writeFiles(source, { "package.json": packageJson("app", "0.0.0"), ...files });
	const resources = path.join(work, "resources");
	mkdirSync(resources, { recursive: true });
	await asar.createPackageWithOptions(
		source,
		path.join(resources, "app.asar"),
		{
			unpack: "**/*.node",
		},
	);
	return {
		platform: "darwin",
		resources,
		nativeFiles: ["Electron Framework.framework"],
		electronVersion: manifest.electron.version,
		hasAppImage: false,
		...overrides,
	};
}

// The fields DuckDB writes before an extension's 256-byte signature.
function writeExtension(
	resources: string,
	extension: string,
	duckdb: string,
): void {
	const footer = Buffer.alloc(512);
	["", "", "", "CPP", extension, duckdb, "osx_arm64", "4"].forEach(
		(field, index) => {
			footer.write(field, index * 32, "latin1");
		},
	);
	const folder = path.join(
		resources,
		"payload",
		"python",
		"duckdb-extensions",
		duckdb,
		"osx_arm64",
	);
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		path.join(folder, "postgres_scanner.duckdb_extension"),
		Buffer.concat([Buffer.from("binary"), footer]),
	);
}

test("reads packed and unpacked files from an asar archive", async () => {
	// Arrange
	const layout = await packApp({
		"dist/main.js": "console.log(1)",
		"build/addon.node": "native",
	});

	// Act
	const files = readAsar(path.join(layout.resources, "app.asar"));

	// Assert
	expect(files.get("dist/main.js")?.toString()).toBe("console.log(1)");
	expect(files.get("build/addon.node")?.toString()).toBe("native");
});

test("copies each packed Node package's licence file", async () => {
	// Arrange
	const layout = await packApp({
		"node_modules/@scope/left-pad/package.json": packageJson(
			"@scope/left-pad",
			"1.3.0",
		),
		"node_modules/@scope/left-pad/LICENSE": "Copyright left-pad authors",
	});

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toContain(
		"--- @scope/left-pad 1.3.0 ---\nLicence: MIT\n\n[LICENSE]\nCopyright left-pad authors",
	);
	expect(notices).toContain("Node packages (1)");
});

test("gives a package without a licence file the text recorded for its version", async () => {
	// Arrange
	const layout = await packApp({
		"node_modules/lazy-val/package.json": packageJson("lazy-val", "1.0.5"),
	});

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toMatch(
		/--- lazy-val 1\.0\.5 ---\nLicence: MIT\n\n\[MIT, recorded from package\.json of lazy-val 1\.0\.5[^\n]*\]\nMIT License\n\nCopyright \(c\) Vladimir Krivosheev\n/,
	);
});

test("refuses a package without a licence file or a text for its version", async () => {
	// Arrange
	const layout = await packApp({
		"node_modules/lazy-val/package.json": packageJson("lazy-val", "1.0.6"),
	});

	// Act
	const build = () => buildNotices(layout, manifest);

	// Assert
	expect(build).toThrow(/lazy-val 1\.0\.6 ships no licence file/);
});

test("names Electron's licence files and gives a recorded framework its licence once", async () => {
	// Arrange
	const layout = await packApp(
		{},
		{
			nativeFiles: [
				"Conductor Helper (GPU).app",
				"Electron Framework.framework",
				"Mantle.framework",
				"ReactiveObjC.framework",
			],
		},
	);

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toContain(
		"They cover these files: Conductor Helper (GPU).app, Electron Framework.framework.",
	);
	expect(notices).toContain(
		"--- ReactiveObjC 74ab5baccc6f7202c8ac69a8d1e152c29dc1ea76 ---\nLicence: MIT\nCopyright (c) 2012 - 2016, GitHub, Inc.\n",
	);
	expect(notices.match(/\nMIT licence text\n/g)).toHaveLength(1);
});

test("prints the full pinned notice of a native framework that bundles other code", async () => {
	// Arrange
	const layout = await packApp(
		{},
		{ nativeFiles: ["Mantle.framework", "Squirrel.framework"] },
	);

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toContain("Proton is copyright (c) 2012, Bitswift, Inc.");
	expect(notices).toContain("Copyright (c) 2006-2013 Andy Matuschak.");
	expect(notices).toContain("Copyright 2003-2005 Colin Percival");
	expect(notices).toContain("Copyright (c) 2008-2010 Yuta Mori");
});

test("refuses a native file the manifest does not name", async () => {
	// Arrange
	const layout = await packApp({}, { nativeFiles: ["Unknown.framework"] });

	// Act
	const build = () => buildNotices(layout, manifest);

	// Assert
	expect(build).toThrow(/Unknown\.framework has no entry in the manifest/);
});

test("refuses an Electron other than the one the manifest records", async () => {
	// Arrange
	const layout = await packApp({}, { electronVersion: "99.0.0" });

	// Act
	const build = () => buildNotices(layout, manifest);

	// Assert
	expect(build).toThrow(/Electron 99\.0\.0 is not the/);
});

test("gives each file the AppImage adds its licence and what it includes", async () => {
	// Arrange
	const layout = await packApp(
		{},
		{
			platform: "linux",
			nativeFiles: ["libffmpeg.so"],
			hasAppImage: true,
		},
	);

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toContain(
		"--- libindicator 12.10.2+14.04.20140402-0ubuntu1 ---\nLicence: GPL-3.0-only\n",
	);
	expect(notices).toContain("Files: usr/lib/libindicator.so.7");
	expect(notices).toContain("  squashfuse 1f98030: LicenseRef-squashfuse (");
	expect(notices).toContain("\nGPL-3.0-only licence text\n");
	expect(notices).toContain("\nLGPL-2.0-or-later licence text\n");
	expect(notices.split("\nUnresolved\n")[1]).toContain(
		"Nothing is unresolved.",
	);
});

test("gives d3dcompiler_47.dll the Windows SDK licence on Windows", async () => {
	// Arrange
	const layout = await packApp(
		{},
		{ platform: "win32", nativeFiles: ["d3dcompiler_47.dll", "ffmpeg.dll"] },
	);

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(notices).toContain(
		"--- Direct3D HLSL Compiler 10.0.28000.2270 ---\nLicence: LicenseRef-Windows-SDK\n",
	);
	expect(notices).toContain("Files: d3dcompiler_47.dll");
	expect(notices).toContain("\nLicenseRef-Windows-SDK licence text\n");
	expect(notices.split("\nUnresolved\n")[1]).toContain(
		"Nothing is unresolved.",
	);
});

test("lists a file the manifest marks unresolved under Unresolved", async () => {
	// Arrange
	const layout = await packApp(
		{},
		{ platform: "win32", nativeFiles: ["unknown.dll", "ffmpeg.dll"] },
	);

	// Act
	const notices = buildNotices(layout, {
		...manifest,
		unresolved: { win32: ["unknown.dll"] },
	});

	// Assert
	expect(notices.split("\nUnresolved\n")[1]).toContain("- unknown.dll");
});

test("names the DuckDB extension and what it includes only when the payload holds it", async () => {
	// Arrange
	const layout = await packApp({});
	const without = buildNotices(layout, manifest);
	writeExtension(layout.resources, "318dabb", "v1.5.6");

	// Act
	const notices = buildNotices(layout, manifest);

	// Assert
	expect(without).not.toContain("DuckDB postgres extension");
	expect(notices).toContain(
		"--- DuckDB postgres extension (postgres_scanner) 318dabb, for DuckDB v1.5.6 ---",
	);
	expect(notices).toContain(
		"File: payload/python/duckdb-extensions/v1.5.6/osx_arm64/postgres_scanner.duckdb_extension",
	);
	expect(notices).toContain("  libpq 18.3: PostgreSQL (");
	expect(notices).toContain("\nPostgreSQL licence text\n");
	expect(notices).toContain("\nApache-2.0 licence text\n");
});

test("refuses a DuckDB extension the manifest does not record", async () => {
	// Arrange
	const layout = await packApp({});
	writeExtension(layout.resources, "abc1234", "v1.5.6");

	// Act
	const build = () => buildNotices(layout, manifest);

	// Assert
	expect(build).toThrow(/abc1234 for DuckDB v1\.5\.6 has no entry/);
});
