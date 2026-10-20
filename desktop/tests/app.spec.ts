import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	_electron,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { BACKEND_VARIABLE, ROOT_VARIABLE } from "../src/settings.ts";

const require = createRequire(import.meta.url);
// The CommonJS module object, so `launchReadingStdout` can replace `spawn` on it.
const childProcess: typeof import("node:child_process") =
	require("node:child_process");
const desktop = path.join(import.meta.dirname, "..");
const backend =
	process.env[BACKEND_VARIABLE] ||
	path.join(
		desktop,
		"..",
		"backend",
		".venv",
		...(process.platform === "win32"
			? ["Scripts", "tz-ps-composer.exe"]
			: ["bin", "tz-ps-composer"]),
	);
// The built app's executable, once packaged; otherwise Electron runs this directory.
const packaged = process.env.DESKTOP_APP_EXECUTABLE || undefined;
const LISTENING = /Backend (\d+) listening at (\S+)/g;

interface Launched {
	app: ElectronApplication;
	page: Page;
	root: string;
	userData: string;
	backendPids(): number[];
}

let scratch: string;
const running = new Set<ElectronApplication>();

test.beforeAll(() => {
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

function environment(root: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		[BACKEND_VARIABLE]: backend,
		[ROOT_VARIABLE]: root,
	};
	delete env.TZ_PS_COMPOSER_CONFIG;
	return env;
}

async function launch(): Promise<Launched> {
	const root = path.join(scratch, "root");
	const userData = path.join(scratch, "user-data");
	const { executablePath, args } = commandLine(userData);
	const { app, stdout } = await launchReadingStdout({
		executablePath,
		args,
		env: environment(root) as Record<string, string>,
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
		desktop: (window as { desktop?: unknown }).desktop,
		require: typeof (window as { require?: unknown }).require,
		process: typeof (window as { process?: unknown }).process,
	}));

	// Assert
	expect(seen).toEqual({
		desktop: {},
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
