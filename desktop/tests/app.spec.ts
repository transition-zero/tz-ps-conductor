import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	_electron,
	type APIRequestContext,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	ROOT_VARIABLE,
} from "../src/settings.ts";
import {
	GITHUB_VARIABLE,
	OWNER,
	REPO,
	type UpdateState,
} from "../src/updates.ts";
import { type FakeGitHub, startFakeGitHub } from "./fixtures/fake-github.ts";

const require = createRequire(import.meta.url);
// The CommonJS module object, so `launchReadingStdout` can replace `spawn` on it.
const childProcess: typeof import("node:child_process") =
	require("node:child_process");
const desktop = path.join(import.meta.dirname, "..");
// The built app's executable, once packaged; otherwise Electron runs this directory.
const packaged = process.env.DESKTOP_APP_EXECUTABLE || undefined;
// A packaged app runs the backend it carries unless the environment names another.
const backend =
	process.env[BACKEND_VARIABLE] ||
	(packaged === undefined
		? path.join(
				desktop,
				"..",
				"backend",
				".venv",
				...(process.platform === "win32"
					? ["Scripts", "tz-ps-composer.exe"]
					: ["bin", "tz-ps-composer"]),
			)
		: undefined);
const LISTENING = /Backend (\d+) listening at (\S+)/g;
const TOKEN = "gho_fakeTokenForTheAppTests";
// Nothing listens on the discard port, so a test's update check reaches no GitHub.
const NO_GITHUB = "http://127.0.0.1:9";
const CALLIOPE_EXAMPLE = path.join(
	desktop,
	"..",
	"backend",
	"tests",
	"fixtures",
	"calliope",
	"national_scale.nc",
);

interface Launched {
	app: ElectronApplication;
	page: Page;
	root: string;
	userData: string;
	backendPids(): number[];
}

let scratch: string;
let github: FakeGitHub | undefined;
const running = new Set<ElectronApplication>();

test.beforeAll(() => {
	if (backend === undefined) {
		return;
	}
	const missing = `No backend at ${backend}; set ${BACKEND_VARIABLE} to a tz-ps-composer`;
	if (process.env.CI && !existsSync(backend)) {
		throw new Error(missing);
	}
	test.skip(!existsSync(backend), missing);
});

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-app-"));
});

// A test that fails before its own close leaves the app running, and its backend holding
// the root's log open, which Windows will not delete.
test.afterEach(async () => {
	await Promise.all([...running].map((app) => app.close()));
	await github?.close();
	github = undefined;
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

function commandLine(userData: string) {
	const appArgs = [`--user-data-dir=${userData}`];
	return packaged === undefined
		? {
				// Resolved only here: resolving it downloads Electron when it is missing.
				executablePath: require("electron") as string,
				args: [desktop, ...appArgs],
			}
		: { executablePath: packaged, args: appArgs };
}

function environment(
	root: string,
	extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
	// GH_TOKEN, which gh prefers to its own login, keeps a real token out of the tests.
	const env: NodeJS.ProcessEnv = {
		...process.env,
		[ROOT_VARIABLE]: root,
		[GITHUB_VARIABLE]: NO_GITHUB,
		GH_TOKEN: TOKEN,
		...extra,
	};
	if (backend !== undefined) {
		env[BACKEND_VARIABLE] = backend;
	}
	delete env[CONFIG_VARIABLE];
	return env;
}

async function launch(extra: NodeJS.ProcessEnv = {}): Promise<Launched> {
	const root = path.join(scratch, "root");
	const userData = path.join(scratch, "user-data");
	const { executablePath, args } = commandLine(userData);
	const { app, stdout } = await launchReadingStdout({
		executablePath,
		args,
		env: environment(root, extra) as Record<string, string>,
	});
	running.add(app);
	app.on("close", () => running.delete(app));
	const page = await app.firstWindow();
	return {
		app,
		page,
		root,
		userData,
		backendPids: () =>
			[...stdout().matchAll(LISTENING)].map((match) => Number(match[1])),
	};
}

/** The backend can be listening before `_electron.launch` returns, and Playwright reads
 * the app's stdout from the moment it spawns it, so a listener added after the launch
 * misses that line. This one goes on as Playwright spawns the app, through the
 * `child_process` module Playwright looks `spawn` up on at each call. */
async function launchReadingStdout(
	options: Parameters<typeof _electron.launch>[0],
): Promise<{ app: ElectronApplication; stdout(): string }> {
	const outputs = new Map<ChildProcess, string>();
	const original = childProcess.spawn;
	childProcess.spawn = ((...args: Parameters<typeof original>) => {
		const child = original(...args);
		outputs.set(child, "");
		child.stdout?.on("data", (chunk: Buffer) => {
			outputs.set(child, (outputs.get(child) ?? "") + chunk.toString("utf8"));
		});
		return child;
	}) as typeof original;
	let app: ElectronApplication;
	try {
		app = await _electron.launch(options);
	} finally {
		childProcess.spawn = original;
	}
	if (!outputs.has(app.process())) {
		await app.close();
		throw new Error(
			"Playwright no longer spawns the app through child_process",
		);
	}
	return { app, stdout: () => outputs.get(app.process()) ?? "" };
}

async function expectProjectsPage(page: Page) {
	await expect(
		page.getByRole("main").getByRole("button", { name: "New project" }).first(),
	).toBeVisible();
	expect(new URL(page.url()).pathname).toBe("/projects");
}

async function minimize(app: ElectronApplication): Promise<boolean> {
	await app.evaluate(({ BrowserWindow }) => {
		BrowserWindow.getAllWindows()[0]?.minimize();
	});
	try {
		await expect
			.poll(
				() =>
					app.evaluate(({ BrowserWindow }) =>
						BrowserWindow.getAllWindows()[0]?.isMinimized(),
					),
				{ timeout: 5_000 },
			)
			.toBe(true);
		return true;
	} catch {
		return false;
	}
}

function isAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

test("shows the projects page from the backend it starts, and stops that backend on quit", async () => {
	// Arrange
	const { app, page, backendPids } = await launch();

	// Act
	await expectProjectsPage(page);
	const [pid] = backendPids();
	await app.close();

	// Assert
	expect(pid).toBeDefined();
	expect(isAlive(pid ?? 0)).toBe(false);
});

test("serves the next launch from the same origin, so the page keeps its storage", async () => {
	// Arrange
	const first = await launch();
	await expectProjectsPage(first.page);
	const origin = new URL(first.page.url()).origin;
	await first.page.evaluate(() => localStorage.setItem("kept", "yes"));
	await first.app.close();

	// Act
	const second = await launch();
	await expectProjectsPage(second.page);

	// Assert
	expect(new URL(second.page.url()).origin).toBe(origin);
	expect(await second.page.evaluate(() => localStorage.getItem("kept"))).toBe(
		"yes",
	);
	await second.app.close();
});

test("gives the page the desktop bridge and no Node", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectProjectsPage(page);

	// Act
	const seen = await page.evaluate(() => ({
		desktop: {
			updates: Object.keys(
				(window as { desktop?: { updates?: object } }).desktop?.updates ?? {},
			).sort(),
		},
		require: typeof (window as { require?: unknown }).require,
		process: typeof (window as { process?: unknown }).process,
	}));

	// Assert
	expect(seen).toEqual({
		desktop: {
			updates: [
				"check",
				"getState",
				"onStateChange",
				"openDownload",
				"restartToInstall",
				"setChannel",
			],
		},
		require: "undefined",
		process: "undefined",
	});
	await app.close();
});

test("is named for the product, not the package", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectProjectsPage(page);

	// Act
	const name = await app.evaluate(({ app }) => app.name);

	// Assert
	expect(name).toBe("TZ Power System Composer");
	await app.close();
});

test("a second launch focuses the first window", async () => {
	// Arrange
	const { app, page, root, userData } = await launch();
	await expectProjectsPage(page);
	const minimized = await minimize(app);
	if (!minimized) {
		expect(
			process.platform,
			"minimize failed on a desktop with a window manager",
		).toBe("linux");
		test.info().annotations.push({
			type: "unchecked",
			description:
				"This display has no window manager to minimize with, so only the lock is checked",
		});
	}

	// Act
	const { executablePath, args } = commandLine(userData);
	const second = spawn(executablePath, args, {
		env: environment(root),
		stdio: "ignore",
	});
	const exitCode = await new Promise<number | null>((resolve) =>
		second.on("exit", resolve),
	);

	// Assert
	expect(exitCode).toBe(0);
	await expect
		.poll(() =>
			app.evaluate(({ BrowserWindow }) => {
				const windows = BrowserWindow.getAllWindows();
				return { count: windows.length, minimized: windows[0]?.isMinimized() };
			}),
		)
		.toEqual({ count: 1, minimized: false });
	await app.close();
});

test("restarts a crashed backend and offers its log", async () => {
	// Arrange
	const { app, page, root, backendPids } = await launch();
	await expectProjectsPage(page);
	await app.evaluate(({ dialog, shell }) => {
		const seen = globalThis as { offered?: string[]; opened?: string[] };
		seen.offered = [];
		seen.opened = [];
		dialog.showMessageBox = (async (
			...args: Parameters<typeof dialog.showMessageBox>
		) => {
			const options = args.at(-1) as Electron.MessageBoxOptions;
			seen.offered?.push(options.message);
			return { response: 0, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
		shell.openPath = async (opened: string) => {
			seen.opened?.push(opened);
			return "";
		};
	});
	const [first] = backendPids();

	// Act
	process.kill(first ?? 0, "SIGKILL");

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	expect(backendPids()[1]).not.toBe(first);
	await expectProjectsPage(page);
	const seen = await app.evaluate(() => {
		const { offered, opened } = globalThis as {
			offered?: string[];
			opened?: string[];
		};
		return { offered, opened };
	});
	expect(seen).toEqual({
		offered: ["Composer stopped unexpectedly"],
		opened: [path.join(root, "logs")],
	});
	await app.close();
});

test("sends other origins to the system browser, not the window", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectProjectsPage(page);
	await app.evaluate(({ shell }) => {
		const seen = globalThis as { openedExternally?: string[] };
		seen.openedExternally = [];
		shell.openExternal = async (url: string) => {
			seen.openedExternally?.push(url);
		};
	});
	const shown = page.url();

	// Act
	await page.evaluate(() => {
		window.open("https://example.com/opened", "_blank");
	});
	await page.evaluate(() => {
		window.location.assign("https://example.com/navigated");
	});

	// Assert
	await expect
		.poll(() =>
			app.evaluate(
				() => (globalThis as { openedExternally?: string[] }).openedExternally,
			),
		)
		.toEqual(["https://example.com/opened", "https://example.com/navigated"]);
	expect(app.windows()).toHaveLength(1);
	expect(page.url()).toBe(shown);
	await app.close();
});

function withoutOnPath(names: readonly string[]): NodeJS.ProcessEnv {
	const key =
		Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ??
		"PATH";
	const kept = (process.env[key] ?? "")
		.split(path.delimiter)
		.filter(
			(directory) =>
				!names.some((name) =>
					["", ".exe"].some((suffix) =>
						existsSync(path.join(directory, `${name}${suffix}`)),
					),
				),
		);
	return { [key]: kept.join(path.delimiter) };
}

function apiUrl(page: Page, route: string): string {
	return new URL(`/api${route}`, page.url()).toString();
}

async function json(
	request: Promise<Awaited<ReturnType<APIRequestContext["get"]>>>,
	status: number,
) {
	const response = await request;
	const body = await response.text();
	expect(response.status(), body).toBe(status);
	return JSON.parse(body);
}

async function pollUntil(
	page: Page,
	route: string,
	terminal: readonly string[],
): Promise<{ status: string }> {
	let latest = { status: "" };
	await expect
		.poll(
			async () => {
				// A poll can meet a keep-alive connection the server is just closing.
				latest = await json(
					page.request.get(apiUrl(page, route), { maxRetries: 2 }),
					200,
				);
				return terminal.includes(latest.status);
			},
			{ timeout: 180_000, intervals: [1_000] },
		)
		.toBe(true);
	return latest;
}

async function timeToListening(
	extra: NodeJS.ProcessEnv,
): Promise<{ launched: Launched; seconds: number }> {
	const started = Date.now();
	const launched = await launch(extra);
	await expect.poll(() => launched.backendPids().length).toBe(1);
	return { launched, seconds: (Date.now() - started) / 1_000 };
}

async function createNetwork(page: Page) {
	await json(
		page.request.post(apiUrl(page, "/projects"), { data: { name: "smoke" } }),
		201,
	);
	await json(
		page.request.post(apiUrl(page, "/projects/smoke/networks"), {
			data: { name: "grid", framework: "pypsa" },
		}),
		201,
	);
}

/** A PATH with no git and no Python. */
function withoutGitOrPython(): NodeJS.ProcessEnv {
	return withoutTools(["git", "python", "python3"]);
}

/** A PATH without these tools. On macOS the app takes the login shell's PATH, so the
 * login shell is a stand-in that has this one. */
function withoutTools(names: readonly string[]): NodeJS.ProcessEnv {
	const bare = withoutOnPath(names);
	if (process.platform !== "darwin") {
		return bare;
	}
	const shell = path.join(scratch, "login-shell");
	writeFileSync(
		shell,
		`#!/bin/sh\nPATH='${Object.values(bare)[0]}'\nexport PATH\nexec /bin/sh -c "$2"\n`,
		{ mode: 0o755 },
	);
	return { ...bare, SHELL: shell };
}

test("keeps version history with the system git", async () => {
	// Arrange
	const cold = await timeToListening({});
	const { app, page } = cold.launched;
	await expectProjectsPage(page);
	await createNetwork(page);

	// Act
	await json(
		page.request.patch(apiUrl(page, "/projects/smoke/networks/grid"), {
			data: { description: "Saved again" },
		}),
		200,
	);

	// Assert
	const capabilities = await json(
		page.request.get(apiUrl(page, "/capabilities")),
		200,
	);
	expect(capabilities.network_history.is_available).toBe(true);
	const versions = await json(
		page.request.get(apiUrl(page, "/projects/smoke/networks/grid/versions")),
		200,
	);
	expect(versions.items).toHaveLength(2);
	await app.close();
	const warm = await timeToListening({});
	await warm.launched.app.close();
	console.log(
		`Backend listening after ${cold.seconds.toFixed(1)} s on a new root, ${warm.seconds.toFixed(1)} s on that root again`,
	);
});

test("starts with no Python or git on the path, and reports history unavailable", async () => {
	test.skip(
		backend !== undefined,
		"Needs a packaged app running the backend it carries",
	);
	// Arrange
	const { app, page } = await launch(withoutGitOrPython());
	await expectProjectsPage(page);

	// Act
	await createNetwork(page);
	const capabilities = await json(
		page.request.get(apiUrl(page, "/capabilities")),
		200,
	);

	// Assert
	expect(capabilities.network_history).toMatchObject({
		is_available: false,
		reason: "git-not-installed",
	});
	await app.close();
});

test("solves a Calliope network", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectProjectsPage(page);
	await json(
		page.request.post(apiUrl(page, "/projects"), { data: { name: "smoke" } }),
		201,
	);
	const imported = await json(
		page.request.post(
			apiUrl(
				page,
				"/projects/smoke/networks:import?name=national&framework=calliope",
			),
			{
				multipart: {
					file: {
						name: path.basename(CALLIOPE_EXAMPLE),
						mimeType: "application/x-netcdf",
						buffer: readFileSync(CALLIOPE_EXAMPLE),
					},
				},
			},
		),
		202,
	);
	expect(
		await pollUntil(page, `/imports/${imported.id}`, ["succeeded", "failed"]),
	).toMatchObject({ status: "succeeded" });

	// Act
	const run = await json(
		page.request.post(apiUrl(page, "/projects/smoke/networks/national/runs")),
		202,
	);

	// Assert
	expect(
		await pollUntil(page, `/runs/${run.id}`, [
			"succeeded",
			"failed",
			"cancelled",
		]),
	).toMatchObject({ status: "succeeded" });
	await app.close();
});

function updateState(page: Page): Promise<UpdateState> {
	return page.evaluate(() =>
		(
			window as unknown as {
				desktop: { updates: { getState(): Promise<UpdateState> } };
			}
		).desktop.updates.getState(),
	);
}

/** Answers every message box with its first button, and records each message and each
 * URL sent to the system browser. */
async function recordDialogs(app: ElectronApplication): Promise<void> {
	await app.evaluate(({ dialog, shell }) => {
		const seen = globalThis as { offered?: string[]; opened?: string[] };
		seen.offered = [];
		seen.opened = [];
		dialog.showMessageBox = (async (
			...args: Parameters<typeof dialog.showMessageBox>
		) => {
			const options = args.at(-1) as Electron.MessageBoxOptions;
			seen.offered?.push(options.message);
			return { response: 0, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
		shell.openExternal = async (url: string) => {
			seen.opened?.push(url);
		};
	});
}

function recorded(app: ElectronApplication) {
	return app.evaluate(() => {
		const { offered, opened } = globalThis as {
			offered?: string[];
			opened?: string[];
		};
		return { offered, opened };
	});
}

function macDownload(version: string): Record<string, string> {
	const name = `tz-ps-composer-${version}-mac-arm64.dmg`;
	const file = path.join(scratch, name);
	writeFileSync(file, "dmg");
	return { [name]: file };
}

test("on macOS reports a newer release, opens its download, and offers the newest nightly once switched to nightly", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only macOS looks for a download rather than installing in place",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [], token: TOKEN });
	const { app, page, userData } = await launch({
		[GITHUB_VARIABLE]: github.url,
	});
	await expectProjectsPage(page);
	await recordDialogs(app);
	await page.evaluate(() =>
		(
			window as unknown as {
				desktop: { updates: { setChannel(c: string): Promise<void> } };
			}
		).desktop.updates.setChannel("stable"),
	);
	const current = await app.evaluate(({ app }) => app.getVersion());
	const [major, minor, patch] = current.split(/[.-]/).map(Number);
	const stable = `${major}.${minor}.${(patch ?? 0) + 1}`;
	const nightly = `${major}.${minor}.${(patch ?? 0) + 2}-nightly.20261020`;
	github.publish({ tag: `v${stable}`, assets: macDownload(stable) });
	github.publish({
		tag: `v${nightly}`,
		prerelease: true,
		assets: macDownload(nightly),
	});

	// Act
	await page.evaluate(() =>
		(
			window as unknown as { desktop: { updates: { check(): Promise<void> } } }
		).desktop.updates.check(),
	);
	const onStable = await updateState(page);
	await page.evaluate(() =>
		(
			window as unknown as {
				desktop: { updates: { setChannel(c: string): Promise<void> } };
			}
		).desktop.updates.setChannel("nightly"),
	);

	// Assert
	expect(onStable).toMatchObject({ status: "available", version: stable });
	expect(await updateState(page)).toMatchObject({
		status: "available",
		channel: "nightly",
		version: nightly,
	});
	const releasePage = `${github.url}/${OWNER}/${REPO}/releases/tag`;
	await expect
		.poll(() => recorded(app))
		.toEqual({
			offered: [
				`Composer ${stable} is available`,
				`Composer ${nightly} is available`,
			],
			opened: [`${releasePage}/v${stable}`, `${releasePage}/v${nightly}`],
		});
	expect(
		JSON.parse(readFileSync(path.join(userData, "preferences.json"), "utf8")),
	).toEqual({ updateChannel: "nightly" });
	await app.close();
});

test("on macOS shows one dialog when Check for Updates finds a release", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only macOS looks for a download rather than installing in place",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [], token: TOKEN });
	const { app, page } = await launch({ [GITHUB_VARIABLE]: github.url });
	await expectProjectsPage(page);
	await recordDialogs(app);
	await page.evaluate(() =>
		(
			window as unknown as {
				desktop: { updates: { setChannel(c: string): Promise<void> } };
			}
		).desktop.updates.setChannel("stable"),
	);
	const current = await app.evaluate(({ app }) => app.getVersion());
	const [major, minor, patch] = current.split(/[.-]/).map(Number);
	const stable = `${major}.${minor}.${(patch ?? 0) + 1}`;
	github.publish({ tag: `v${stable}`, assets: macDownload(stable) });

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("check-for-updates")?.click(),
	);

	// Assert
	await expect
		.poll(async () => (await updateState(page)).status)
		.toBe("available");
	await page.waitForTimeout(500);
	expect((await recorded(app)).offered).toEqual([
		`Composer ${stable} is available`,
	]);
	await app.close();
});

test("Help → Open Logs opens the log folder", async () => {
	// Arrange
	const { app, page, root } = await launch();
	await expectProjectsPage(page);
	await app.evaluate(({ shell }) => {
		const seen = globalThis as { logsOpened?: string[] };
		seen.logsOpened = [];
		shell.openPath = async (opened: string) => {
			seen.logsOpened?.push(opened);
			return "";
		};
	});

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("open-logs")?.click(),
	);

	// Assert
	const opened = await app.evaluate(
		() => (globalThis as { logsOpened?: string[] }).logsOpened,
	);
	expect(opened).toEqual([path.join(root, "logs")]);
	await app.close();
});

test("with no gh, does not fail and links the releases page", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: [], token: TOKEN });
	const { app, page } = await launch({
		[GITHUB_VARIABLE]: github.url,
		GH_TOKEN: undefined,
		...withoutTools(["gh"]),
	});
	await expectProjectsPage(page);
	await recordDialogs(app);

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("check-for-updates")?.click(),
	);

	// Assert
	await expect
		.poll(() => recorded(app))
		.toEqual({
			offered: ["Composer cannot check for updates"],
			opened: [`${github.url}/${OWNER}/${REPO}/releases`],
		});
	expect(await updateState(page)).toMatchObject({ status: "unavailable" });
	expect(github.requests.some((request) => request.authorized)).toBe(false);
	await expectProjectsPage(page);
	await app.close();
});
