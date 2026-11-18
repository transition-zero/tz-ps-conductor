import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { OLD_USER_DATA_FOLDER } from "../src/user-data.ts";

// electron-builder's output directories for this build under the old app's appId and
// productName, and for this build as it is.
const old = process.env.DESKTOP_UPGRADE_FROM || undefined;
const current = process.env.DESKTOP_UPDATE_FROM || undefined;
const OLD_NAME = OLD_USER_DATA_FOLDER;
const NAME = "Conductor";
const PACKAGE_NAME = "tz-ps-composer-desktop";

test.beforeAll(() => {
	test.skip(
		process.platform !== "win32",
		"Only a Windows installer finds the app it replaces",
	);
	test.skip(
		old === undefined || current === undefined,
		"Set DESKTOP_UPGRADE_FROM and DESKTOP_UPDATE_FROM to the old and new builds' release directories",
	);
});

test.afterEach(() => {
	for (const name of [NAME, OLD_NAME]) {
		const uninstaller = path.join(installFolder(), `Uninstall ${name}.exe`);
		// `_?=` runs the uninstaller in place, so it is done when it exits.
		if (existsSync(uninstaller)) {
			spawnSync(uninstaller, ["/S", `_?=${installFolder()}`]);
		}
	}
});

function installFolder(): string {
	return path.join(process.env.LOCALAPPDATA ?? "", "Programs", PACKAGE_NAME);
}

function installer(directory: string): string {
	// electron-builder leaves its uninstaller beside the installer, named `__uninstaller-…`.
	const [name, ...others] = readdirSync(directory).filter(
		(file) => file.endsWith(".exe") && !file.startsWith("__"),
	);
	if (name === undefined || others.length > 0) {
		throw new Error(`${directory} holds no single installer`);
	}
	return path.join(directory, name);
}

/** The display names of the installed apps, old and new. */
function installed(): string[] {
	const json = execFileSync(
		"powershell",
		[
			"-NoProfile",
			"-Command",
			// Windows PowerShell's ConvertTo-Json has no -AsArray; -InputObject keeps one
			// app an array.
			`ConvertTo-Json -InputObject @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -like '${NAME}*' -or $_.DisplayName -like '${OLD_NAME}*' } | ForEach-Object { $_.DisplayName })`,
		],
		{ encoding: "utf8" },
	);
	return JSON.parse(json || "[]");
}

test("a Windows install of the new app replaces the old one rather than installing beside it", () => {
	// Arrange
	execFileSync(installer(old ?? ""), ["/S"]);
	expect(installed()).toEqual([
		expect.stringMatching(new RegExp(`^${OLD_NAME}`)),
	]);

	// Act
	execFileSync(installer(current ?? ""), ["/S"]);

	// Assert
	expect(installed()).toEqual([expect.stringMatching(new RegExp(`^${NAME}`))]);
	expect(existsSync(path.join(installFolder(), `${NAME}.exe`))).toBe(true);
	expect(existsSync(path.join(installFolder(), `${OLD_NAME}.exe`))).toBe(false);
});
