import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
	_electron,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { BACKEND_VARIABLE, ROOT_VARIABLE } from "../src/settings.ts";
import { GITHUB_VARIABLE, type UpdateState } from "../src/updates.ts";
import { type FakeGitHub, startFakeGitHub } from "./fixtures/fake-github.ts";

// electron-builder's output directories for version N, installed first, and N+1, a
// nightly that the test serves from a stand-in for GitHub.
const from = process.env.DESKTOP_UPDATE_FROM || undefined;
const to = process.env.DESKTOP_UPDATE_TO || undefined;
const TOKEN = "gho_fakeTokenForTheUpdateTests";
const INSTALLED_NAME = "TZ Power System Composer";
const PACKAGE_NAME = "tz-ps-composer-desktop";
const fakeBackend = path.join(
	import.meta.dirname,
	"fixtures",
	"fake-backend.mjs",
);

interface Metadata {
	readonly version: string;
	readonly installer: string;
	readonly size: number;
}

let scratch: string;
let github: FakeGitHub | undefined;
let output = "";
const running = new Set<ElectronApplication>();

test.beforeAll(() => {
	test.skip(
		from === undefined || to === undefined,
		"Set DESKTOP_UPDATE_FROM and DESKTOP_UPDATE_TO to two packaged versions' release directories",
	);
	test.skip(
		process.platform === "darwin",
		"An unsigned Mac app does not update in place",
	);
});

// The updater keeps a download here between launches, and the Windows installer keeps a
// copy of itself, which the next differential download starts from.
function updaterCache(): string {
	const base =
		process.platform === "win32"
			? (process.env.LOCALAPPDATA ?? "")
			: process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache");
	return path.join(base, `${PACKAGE_NAME}-updater`);
}

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-update-"));
	rmSync(updaterCache(), { recursive: true, force: true });
});

test.afterEach(async () => {
	await Promise.all([...running].map((app) => app.close()));
	await test.info().attach("app output", { body: output });
	if (test.info().status !== test.info().expectedStatus) {
		console.log(output);
		console.log(JSON.stringify(github?.requests, null, 1));
	}
	output = "";
	await github?.close();
	github = undefined;
	if (process.platform === "win32") {
		uninstall();
	}
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

function metadata(directory: string, channel: string): Metadata {
	// electron-updater's names: no suffix on Windows, and Linux's arch on any but x64.
	const linux = process.arch === "x64" ? "-linux" : `-linux-${process.arch}`;
	const name = `${channel}${process.platform === "linux" ? linux : ""}.yml`;
	const text = readFileSync(path.join(directory, name), "utf8");
	const field = (pattern: RegExp) => {
		const value = pattern.exec(text)?.[1];
		if (value === undefined) {
			throw new Error(`${name} has no ${pattern}`);
		}
		return value.trim();
	};
	const installer = field(/^path: (.+)$/m);
	return {
		version: field(/^version: (.+)$/m),
		installer,
		size: statSync(path.join(directory, installer)).size,
	};
}

/** Installs N and returns the path the installed app runs from. */
function install(installer: string): string {
	if (process.platform === "win32") {
		execFileSync(installer, ["/S"]);
		return installedExecutable();
	}
	const applications = path.join(scratch, "Applications");
	mkdirSync(applications);
	const appImage = path.join(applications, path.basename(installer));
	copyFileSync(installer, appImage);
	chmodSync(appImage, 0o755);
	return appImage;
}

function installedExecutable(): string {
	const programs = path.join(process.env.LOCALAPPDATA ?? "", "Programs");
	return path.join(programs, PACKAGE_NAME, `${INSTALLED_NAME}.exe`);
}

function uninstall(): void {
	const uninstaller = path.join(
		path.dirname(installedExecutable()),
		`Uninstall ${INSTALLED_NAME}.exe`,
	);
	// `_?=` runs the uninstaller in place, so it is done when it exits.
	if (existsSync(uninstaller)) {
		spawnSync(uninstaller, ["/S", `_?=${path.dirname(uninstaller)}`]);
	}
}

function installedVersion(): string {
	return execFileSync(
		"powershell",
		[
			"-NoProfile",
			"-Command",
			`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -like '${INSTALLED_NAME}*').DisplayVersion`,
		],
		{ encoding: "utf8" },
	).trim();
}

async function launch(
	executable: string,
	env: NodeJS.ProcessEnv,
): Promise<{ app: ElectronApplication; page: Page }> {
	const userData = path.join(scratch, "user-data");
	mkdirSync(userData, { recursive: true });
	writeFileSync(
		path.join(userData, "preferences.json"),
		JSON.stringify({ updateChannel: "nightly" }),
	);
	const { GH_TOKEN, GITHUB_TOKEN, ...inherited } = process.env;
	const app = await _electron.launch({
		executablePath: executable,
		args: [`--user-data-dir=${userData}`],
		env: {
			...inherited,
			[ROOT_VARIABLE]: path.join(scratch, "root"),
			[GITHUB_VARIABLE]: github?.url ?? "",
			GH_CONFIG_DIR: path.join(scratch, "gh"),
			...env,
		} as Record<string, string>,
	});
	running.add(app);
	app.on("close", () => running.delete(app));
	for (const stream of [app.process().stdout, app.process().stderr]) {
		stream?.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
	}
	const page = await app.firstWindow();
	await expect
		.poll(() => page.url(), { timeout: 180_000 })
		.toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
	return { app, page };
}

function updateState(page: Page): Promise<UpdateState> {
	return page.evaluate(() =>
		(
			window as unknown as {
				desktop: { updates: { getState(): Promise<UpdateState> } };
			}
		).desktop.updates.getState(),
	);
}

async function waitUntilReady(page: Page, version: string): Promise<void> {
	let state: UpdateState | undefined;
	await expect
		.poll(
			async () => {
				state = await updateState(page);
				return ["ready", "error", "unavailable"].includes(state.status);
			},
			{ timeout: 600_000, intervals: [1_000] },
		)
		.toBe(true);
	expect(state).toMatchObject({ status: "ready", version });
}

/** Waits for the installer the app started on quit to put N+1 in place. */
async function waitUntilInstalled(
	installed: string,
	next: Metadata,
): Promise<string> {
	if (process.platform === "win32") {
		await expect
			.poll(() => installedVersion(), {
				timeout: 300_000,
				intervals: [2_000],
			})
			.toBe(next.version);
		// The installer keeps a copy of itself for the next differential download last.
		const kept = path.join(updaterCache(), "installer.exe");
		await expect
			.poll(() => (existsSync(kept) ? statSync(kept).size : 0), {
				timeout: 120_000,
			})
			.toBe(next.size);
		return installed;
	}
	const replaced = path.join(path.dirname(installed), next.installer);
	await expect
		.poll(() => [existsSync(installed), existsSync(replaced)], {
			timeout: 120_000,
		})
		.toEqual([false, true]);
	return replaced;
}

function record(feed: string, next: Metadata, bytes: number): void {
	const percent = ((100 * bytes) / next.size).toFixed(1);
	const line = `| ${process.platform} | ${feed} | ${next.installer} | ${next.size} | ${bytes} | ${percent}% |`;
	console.log(line);
	test.info().annotations.push({ type: "downloaded", description: line });
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) {
		appendFileSync(summary, `${line}\n`);
	}
}

/** The installers, blockmaps and update metadata electron-builder wrote to a release
 * directory. */
function releaseAssets(directory: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(directory)
			.filter(
				(name) =>
					/\.(exe|AppImage|blockmap|yml)$/.test(name) &&
					name !== "builder-debug.yml",
			)
			.map((name) => [name, path.join(directory, name)]),
	);
}

/** N+1 as the newest release, and N below it: an NSIS update finds N's blockmap in N's
 * release, by N's version in N+1's URL. */
async function serveNext(token: string | undefined): Promise<Metadata> {
	const next = metadata(to ?? "", "nightly");
	const current = metadata(from ?? "", "latest");
	github = await startFakeGitHub({
		token,
		releases: [
			{
				tag: `v${next.version}`,
				prerelease: true,
				assets: releaseAssets(to ?? ""),
			},
			{ tag: `v${current.version}`, assets: releaseAssets(from ?? "") },
		],
	});
	return next;
}

test("updates N to the next nightly through the public feed, downloading only the blocks that changed", async () => {
	// Arrange
	const next = await serveNext(undefined);
	const current = metadata(from ?? "", "latest");
	const installed = install(path.join(from ?? "", current.installer));
	const { app, page } = await launch(installed, {});

	// Act
	await waitUntilReady(page, next.version);
	const downloaded = github?.bytesServed(next.installer) ?? 0;
	await app.close();
	const updated = await waitUntilInstalled(installed, next);

	// Assert
	record("public", next, downloaded);
	expect(downloaded).toBeGreaterThan(0);
	expect(downloaded).toBeLessThan(next.size);
	const relaunched = await launch(updated, {});
	expect(await relaunched.app.evaluate(({ app }) => app.getVersion())).toBe(
		next.version,
	);
	await relaunched.app.close();
});

test("updates N to the next nightly through the private feed with the gh token, downloading it whole", async () => {
	// Arrange
	const next = await serveNext(TOKEN);
	const current = metadata(from ?? "", "latest");
	const installed = install(path.join(from ?? "", current.installer));
	const { app, page } = await launch(installed, { GH_TOKEN: TOKEN });

	// Act
	await waitUntilReady(page, next.version);
	const downloaded = github?.bytesServed(next.installer) ?? 0;
	await app.close();
	const updated = await waitUntilInstalled(installed, next);

	// Assert
	record("private", next, downloaded);
	expect(downloaded).toBe(next.size);
	const relaunched = await launch(updated, { GH_TOKEN: TOKEN });
	expect(await relaunched.app.evaluate(({ app }) => app.getVersion())).toBe(
		next.version,
	);
	await relaunched.app.close();
});

test("keeps the update while a run is in progress, and installs it at the first quit after", async () => {
	test.skip(
		process.platform !== "linux",
		"The stand-in backend is a script, which Windows will not run as a backend",
	);
	// Arrange
	const next = await serveNext(undefined);
	const current = metadata(from ?? "", "latest");
	const installed = install(path.join(from ?? "", current.installer));
	const backend = path.join(scratch, "fake-backend");
	writeFileSync(
		backend,
		`#!/bin/sh\nexec '${process.execPath}' '${fakeBackend}' "$@"\n`,
		{ mode: 0o755 },
	);
	const during = await launch(installed, {
		[BACKEND_VARIABLE]: backend,
		FAKE_BACKEND_RUNS: "succeeded,running",
	});
	await waitUntilReady(during.page, next.version);

	// Act
	await during.app.close();
	const keptOnQuit = existsSync(installed);
	const after = await launch(installed, {
		[BACKEND_VARIABLE]: backend,
		FAKE_BACKEND_RUNS: "succeeded,failed",
	});
	await waitUntilReady(after.page, next.version);
	await after.app.close();

	// Assert
	expect(keptOnQuit).toBe(true);
	await waitUntilInstalled(installed, next);
});
