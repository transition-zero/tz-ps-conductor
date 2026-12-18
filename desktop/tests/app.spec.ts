import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir, totalmem } from "node:os";
import path from "node:path";
import {
	_electron,
	type APIRequestContext,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { calculateSolveMemory } from "../src/config-document.ts";
import {
	findGurobiPin,
	GUROBI_STAND_IN_VARIABLE,
	gurobiFolderName,
	type WheelPin,
} from "../src/gurobi.ts";
import { NO_USERPILOT_VARIABLE } from "../src/product-tips.ts";
import {
	BACKEND_VARIABLE,
	CONFIG_VARIABLE,
	ROOT_VARIABLE,
	USAGE_APP_TOKEN_VARIABLE,
} from "../src/settings.ts";
import {
	GITHUB_VARIABLE,
	OWNER,
	REPO,
	type UpdateState,
} from "../src/updates.ts";
import { USER_DATA_FOLDER } from "../src/user-data.ts";
import { installFailingGh } from "./fixtures/failing-gh.ts";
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
					? ["Scripts", "tz-ps-conductor.exe"]
					: ["bin", "tz-ps-conductor"]),
			)
		: undefined);
const LISTENING = /Backend (\d+) listening at (\S+)/g;
// Nothing listens on the discard port, so a test's update check reaches no GitHub.
const NO_GITHUB = "http://127.0.0.1:9";

interface Launched {
	app: ElectronApplication;
	page: Page;
	root: string;
	/** Empty when the app pinned its own folder. */
	userData: string;
	backendPids(): number[];
	/** The app's stdout and stderr as they came, which carry the backend's own. */
	output(): string;
}

type Evidence = Pick<Launched, "backendPids" | "output">;

let scratch: string;
let github: FakeGitHub | undefined;
const launched = new Map<ElectronApplication, Evidence>();
const running = new Set<ElectronApplication>();
const servers = new Set<Server>();

test.beforeAll(() => {
	if (backend === undefined) {
		return;
	}
	const missing = `No backend at ${backend}; set ${BACKEND_VARIABLE} to a tz-ps-conductor`;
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
	const testInfo = test.info();
	if (testInfo.status !== testInfo.expectedStatus) {
		[...launched.values()].forEach((evidence, index) => {
			keepEvidence(evidence, testInfo.outputPath(`app-${index}`));
		});
	}
	try {
		await Promise.all(
			[...running].map(async (app) => {
				// A page left keeping itself by a failed test would refuse the close.
				await release(app, 1_000_000).catch(() => {});
				await app
					.evaluate(({ BrowserWindow }) =>
						Promise.all(
							BrowserWindow.getAllWindows().map((shown) =>
								shown.webContents
									.executeJavaScript("window.saved?.()")
									.catch(() => {}),
							),
						),
					)
					.catch(() => {});
				await app.close();
			}),
		);
	} finally {
		for (const server of servers) {
			server.close();
		}
		servers.clear();
	}
	launched.clear();
	await github?.close();
	github = undefined;
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

/** No `userData` leaves the app to pin its own folder. */
function commandLine(userData: string | undefined) {
	const appArgs = userData === undefined ? [] : [`--user-data-dir=${userData}`];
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
	const env: NodeJS.ProcessEnv = {
		...process.env,
		[ROOT_VARIABLE]: root,
		[GITHUB_VARIABLE]: NO_GITHUB,
		// Off: the backend writes a demo project into an empty storage root, which costs
		// each launch two network saves these tests do not read.
		TZ_PS_CONDUCTOR_SEED: "0",
	};
	if (backend !== undefined) {
		env[BACKEND_VARIABLE] = backend;
	}
	delete env[CONFIG_VARIABLE];
	return { ...env, ...extra };
}

/** `userData: null` leaves the app to pin its own folder. Otherwise the app is given a
 * `preferences.json` there that dismisses the welcome dialog, unless `welcomeShown` is
 * false. */
async function launch(
	extra: NodeJS.ProcessEnv = {},
	{
		userData = path.join(scratch, "user-data"),
		welcomeShown = true,
		preferences = {},
	}: {
		userData?: string | null;
		welcomeShown?: boolean;
		preferences?: Record<string, unknown>;
	} = {},
): Promise<Launched> {
	const root = path.join(scratch, "root");
	if (userData !== null) {
		mkdirSync(userData, { recursive: true });
		writeFileSync(
			path.join(userData, "preferences.json"),
			JSON.stringify({
				...(welcomeShown ? { welcomeShown } : {}),
				...preferences,
			}),
		);
	}
	const { executablePath, args } = commandLine(userData ?? undefined);
	const { app, stdout, output } = await launchReadingStdout({
		executablePath,
		args,
		env: environment(root, extra) as Record<string, string>,
	});
	const backendPids = () =>
		[...stdout().matchAll(LISTENING)].map((match) => Number(match[1]));
	launched.set(app, { backendPids, output });
	running.add(app);
	app.on("close", () => running.delete(app));
	const page = await app.firstWindow();
	return {
		app,
		page,
		root,
		userData: userData ?? "",
		backendPids,
		output,
	};
}

/** Runs while a failed test's app is still up, so a hung backend can still be read, and
 * before `afterEach` deletes the root and its `logs/`. Where py-spy is on the PATH, as
 * desktop.yml puts it on Windows, it dumps each backend's Python stacks. */
function keepEvidence(evidence: Evidence, folder: string) {
	mkdirSync(folder, { recursive: true });
	writeFileSync(path.join(folder, "output.txt"), evidence.output());
	copyLogs(scratch, path.join(folder, "scratch"));
	for (const pid of evidence.backendPids()) {
		const dump = spawnSync(
			"py-spy",
			["dump", "--locals", "--pid", String(pid)],
			{ encoding: "utf8", timeout: 60_000 },
		);
		writeFileSync(
			path.join(folder, `py-spy-${pid}.txt`),
			dump.error === undefined
				? `${dump.stdout}${dump.stderr}`
				: String(dump.error),
		);
	}
}

/** Every `logs/` folder and `.log` file under `from`, since a test can move the storage
 * folder or point the log file elsewhere. */
function copyLogs(from: string, to: string) {
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		const source = path.join(from, entry.name);
		const target = path.join(to, entry.name);
		if (entry.isDirectory() && entry.name === "logs") {
			cpSync(source, target, { recursive: true });
		} else if (entry.isDirectory()) {
			copyLogs(source, target);
		} else if (entry.name.endsWith(".log")) {
			mkdirSync(to, { recursive: true });
			cpSync(source, target);
		}
	}
}

/** The backend can be listening before `_electron.launch` returns, and Playwright reads
 * the app's stdout from the moment it spawns it, so a listener added after the launch
 * misses that line. This one goes on as Playwright spawns the app, through the
 * `child_process` module Playwright looks `spawn` up on at each call. */
async function launchReadingStdout(
	options: Parameters<typeof _electron.launch>[0],
): Promise<{ app: ElectronApplication; stdout(): string; output(): string }> {
	const stdouts = new Map<ChildProcess, string>();
	const outputs = new Map<ChildProcess, string>();
	const append =
		(into: Map<ChildProcess, string>, child: ChildProcess) =>
		(chunk: string) => {
			into.set(child, (into.get(child) ?? "") + chunk);
		};
	const original = childProcess.spawn;
	childProcess.spawn = ((...args: Parameters<typeof original>) => {
		const child = original(...args);
		stdouts.set(child, "");
		outputs.set(child, "");
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", append(stdouts, child));
		child.stdout?.on("data", append(outputs, child));
		child.stderr?.on("data", append(outputs, child));
		return child;
	}) as typeof original;
	let app: ElectronApplication;
	try {
		app = await _electron.launch(options);
	} finally {
		childProcess.spawn = original;
	}
	if (!stdouts.has(app.process())) {
		await app.close();
		throw new Error(
			"Playwright no longer spawns the app through child_process",
		);
	}
	return {
		app,
		stdout: () => stdouts.get(app.process()) ?? "",
		output: () => outputs.get(app.process()) ?? "",
	};
}

/** From now on the page keeps itself whenever it is asked to unload, but only once
 * `release` has been called as many times as it has been asked: the test, not the clock,
 * orders the answer. `saved()` in the page stops it. */
async function keepUntilReleased(keeper: Page): Promise<void> {
	await keeper.evaluate(() => {
		let asked = 0;
		// document.cookie is read from the browser on each call, so a cookie the test sets
		// reaches this loop while it blocks the page.
		const released = () =>
			Number(/(?:^|; )release=(\d+)/.exec(document.cookie)?.[1] ?? 0);
		const keep = (event: BeforeUnloadEvent) => {
			asked += 1;
			const until = Date.now() + 30_000;
			while (released() < asked && Date.now() < until) {}
			event.preventDefault();
		};
		window.addEventListener("beforeunload", keep);
		Object.assign(window, {
			saved: () => window.removeEventListener("beforeunload", keep),
		});
	});
}

async function release(app: ElectronApplication, times: number): Promise<void> {
	await app.evaluate(
		({ session }, value) =>
			session.defaultSession.cookies.set({
				url: "http://127.0.0.1/",
				name: "release",
				value,
			}),
		String(times),
	);
}

/** As `isSignedBuild`, read in the app: a packaged app's package.json is in its asar. */
async function runsSignedBuild(app: ElectronApplication): Promise<boolean> {
	return app.evaluate(({ app }) => {
		const fs = process.getBuiltinModule("node:fs");
		try {
			return (
				JSON.parse(fs.readFileSync(`${app.getAppPath()}/package.json`, "utf8"))
					.signed === true
			);
		} catch {
			return false;
		}
	});
}

async function expectHomePage(page: Page) {
	await expect(
		page.getByRole("main").getByRole("button", { name: "New project" }).first(),
	).toBeVisible();
	expect(new URL(page.url()).pathname).toBe("/");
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

test("shows the home page from the backend it starts, and stops that backend on quit", async () => {
	// Arrange
	const { app, page, backendPids } = await launch();

	// Act
	await expectHomePage(page);
	const [pid] = backendPids();
	await app.close();

	// Assert
	expect(pid).toBeDefined();
	expect(isAlive(pid ?? 0)).toBe(false);
});

test("a quit while the page is saving leaves the page and its backend running, and the next quit stops both", async () => {
	// Arrange
	const { app, page, backendPids, output } = await launch();
	await expectHomePage(page);
	const [pid] = backendPids();
	await page.evaluate(() => {
		const keep = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", keep);
		Object.assign(window, {
			saved: () => window.removeEventListener("beforeunload", keep),
		});
	});
	// A page with no user gesture cannot keep itself.
	await page.mouse.click(1, 1);

	// Act
	await app.evaluate(({ app }) => app.quit());
	await expect
		.poll(output)
		.toContain("A page is still saving, so Conductor did not quit");
	const kept = { alive: isAlive(pid ?? 0), url: new URL(page.url()).pathname };
	await page.evaluate(() => (window as unknown as { saved(): void }).saved());
	await app.close();

	// Assert
	expect(kept).toEqual({ alive: true, url: "/" });
	expect(isAlive(pid ?? 0)).toBe(false);
});

test("a quit called off after the backend's page moved again puts that page back on the backend, not on the page before", async () => {
	// Arrange
	const { app, page, output } = await launchOnFakeBackend({});
	const origin = new URL(page.url()).origin;
	const opened = app.waitForEvent("window");
	await page.evaluate(() => window.open(location.href));
	const popup = await opened;
	await popup.waitForLoadState();
	await page.evaluate(() => {
		window.name = "main";
	});
	// The quit leaves the pages in this order, so the second one keeps itself.
	const order = await app.evaluate(({ BrowserWindow }) =>
		Promise.all(
			BrowserWindow.getAllWindows().map((shown) =>
				shown.webContents.executeJavaScript("window.name"),
			),
		),
	);
	const [moved, keeper] = order[0] === "main" ? [page, popup] : [popup, page];
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);

	// Act
	await app.evaluate(({ app }) => app.quit());
	await expect.poll(() => moved.url()).toMatch(/^data:/);
	// As the backend's crashed listener does.
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]?.loadURL("data:text/html,Restarting"),
	);
	await release(app, 1);
	await expect
		.poll(output)
		.toContain("A page is still saving, so Conductor did not quit");
	const restored = await expect
		.poll(() => moved.url())
		.toBe(`${origin}/`)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect(restored).toBe(true);
});

test("quits called off while the backend restarts keep it restartable, leave waiting pages alone while a later quit is prepared, and put each page back on its own address", async () => {
	// Arrange
	const { app, page, backendPids, output } = await launchOnFakeBackend({});
	const route = `${new URL(page.url()).origin}/projects/p1?tab=runs`;
	await page.goto(route);
	const opened = app.waitForEvent("window");
	await page.evaluate(() => window.open(location.href));
	const popup = await opened;
	await popup.waitForLoadState();
	await page.evaluate(() => {
		window.name = "main";
	});
	const order = await app.evaluate(({ BrowserWindow }) =>
		Promise.all(
			BrowserWindow.getAllWindows().map((shown) =>
				shown.webContents.executeJavaScript("window.name"),
			),
		),
	);
	const [moved, keeper] = order[0] === "main" ? [page, popup] : [popup, page];
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const hold = path.join(scratch, "fake-backend-state", "hold-restart");
	writeFileSync(hold, "");

	// Act
	await app.evaluate(({ app }) => app.quit());
	await expect.poll(() => moved.url()).toMatch(/^data:/);
	process.kill(backendPids()[0] ?? 0);
	await expect.poll(output).toContain("Backend stopped");
	await release(app, 1);
	const calledOff = () =>
		output().split("A page is still saving, so Conductor did not quit").length -
		1;
	await expect.poll(calledOff).toBe(1);
	const whileRestarting = moved.url().startsWith("data:");
	await app.evaluate(({ app }) => app.quit());
	rmSync(hold);
	const restarted = await expect
		.poll(() => backendPids().length, { timeout: 10_000 })
		.toBe(2)
		.then(
			() => true,
			() => false,
		);
	// The backend is ready while the second quit still waits on the page keeping itself.
	const heldDuringQuit = calledOff() === 1 && moved.url().startsWith("data:");
	await release(app, 2);
	const calledOffAgain = await expect
		.poll(calledOff, { timeout: 10_000 })
		.toBe(2)
		.then(
			() => true,
			() => false,
		);
	const restored = await expect
		.poll(() => moved.url())
		.toBe(route)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect({
		whileRestarting,
		restarted,
		heldDuringQuit,
		calledOffAgain,
		restored,
	}).toEqual({
		whileRestarting: true,
		restarted: true,
		heldDuringQuit: true,
		calledOffAgain: true,
		restored: true,
	});
});

test("a window on another origin that keeps itself, as one left on the backend's old port can, calls the quit off, and a backend that became ready meanwhile then gets its main window back", async () => {
	// Arrange
	const { app, page, backendPids, output } = await launchOnFakeBackend({});
	const home = page.url();
	const other = createHttpServer((_request, response) =>
		response.end("<p>old port</p>"),
	);
	servers.add(other);
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	const port = (other.address() as AddressInfo).port;
	const opened = app.waitForEvent("window");
	await app.evaluate(
		({ BrowserWindow }, address) => void new BrowserWindow().loadURL(address),
		`http://127.0.0.1:${port}/`,
	);
	const keeper = await opened;
	await keeper.waitForLoadState();
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const hold = path.join(scratch, "fake-backend-state", "hold-restart");
	writeFileSync(hold, "");
	process.kill(backendPids()[0] ?? 0);
	await expect.poll(() => page.url()).toMatch(/^data:/);

	// Act
	await app.evaluate(({ app }) => app.quit());
	rmSync(hold);
	const restarted = await expect
		.poll(() => backendPids().length, { timeout: 10_000 })
		.toBe(2)
		.then(
			() => true,
			() => false,
		);
	const readyBeforeCalledOff = !output().includes(
		"A page is still saving, so Conductor did not quit",
	);
	await release(app, 1);
	const calledOff = await expect
		.poll(output, { timeout: 15_000 })
		.toContain("A page is still saving, so Conductor did not quit")
		.then(
			() => true,
			() => false,
		);
	const mainBack = await expect
		.poll(() => page.url(), { timeout: 10_000 })
		.toBe(home)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect({
		restarted,
		readyBeforeCalledOff,
		calledOff,
		mainBack,
		alive: isAlive(backendPids()[1] ?? 0),
	}).toEqual({
		restarted: true,
		readyBeforeCalledOff: true,
		calledOff: true,
		mainBack: true,
		alive: true,
	});
});

test("a backend page still loading when a quit starts is stopped on a status page, and loaded again when the quit is called off", async () => {
	// Arrange
	const { app, page, backendPids, output } = await launchOnFakeBackend({});
	const home = page.url();
	const other = createHttpServer((_request, response) =>
		response.end("<p>other</p>"),
	);
	servers.add(other);
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	const port = (other.address() as AddressInfo).port;
	const opened = app.waitForEvent("window");
	await app.evaluate(
		({ BrowserWindow }, address) => void new BrowserWindow().loadURL(address),
		`http://127.0.0.1:${port}/`,
	);
	const keeper = await opened;
	await keeper.waitForLoadState();
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const state = path.join(scratch, "fake-backend-state");
	writeFileSync(path.join(state, "hold-restart"), "");
	process.kill(backendPids()[0] ?? 0);
	await expect.poll(() => page.url()).toMatch(/^data:/);
	writeFileSync(path.join(state, "hold-page"), "");
	rmSync(path.join(state, "hold-restart"));
	// Ready: the main window is now loading the backend's page, which waits to answer.
	await expect.poll(() => backendPids().length).toBe(2);

	// Act
	await app.evaluate(({ app }) => app.quit());
	rmSync(path.join(state, "hold-page"));
	const liveWhileQuitting = await expect
		.poll(() => page.url(), { timeout: 1_500 })
		.toBe(home)
		.then(
			() => true,
			() => false,
		);
	await release(app, 1);
	const calledOff = await expect
		.poll(output, { timeout: 15_000 })
		.toContain("A page is still saving, so Conductor did not quit")
		.then(
			() => true,
			() => false,
		);
	const restored = await expect
		.poll(() => page.url(), { timeout: 10_000 })
		.toBe(home)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect({ liveWhileQuitting, calledOff, restored }).toEqual({
		liveWhileQuitting: false,
		calledOff: true,
		restored: true,
	});
});

test("a quit moves a window on a status page to the quitting page, and puts its status page back when the quit is called off", async () => {
	// Arrange
	const { app, output } = await launchOnFakeBackend({});
	const other = createHttpServer((_request, response) =>
		response.end("<p>other</p>"),
	);
	servers.add(other);
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	const port = (other.address() as AddressInfo).port;
	const keeperOpened = app.waitForEvent("window");
	await app.evaluate(
		({ BrowserWindow }, address) => void new BrowserWindow().loadURL(address),
		`http://127.0.0.1:${port}/`,
	);
	const keeper = await keeperOpened;
	await keeper.waitForLoadState();
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const starting = "data:text/html,<p>Starting</p>";
	const statusOpened = app.waitForEvent("window");
	await app.evaluate(
		({ BrowserWindow }, address) => void new BrowserWindow().loadURL(address),
		starting,
	);
	const status = await statusOpened;
	await expect.poll(() => status.url()).toBe(starting);

	// Act
	await app.evaluate(({ app }) => app.quit());
	const quitting = await expect
		.poll(() => decodeURIComponent(status.url()))
		.toContain('<body class="quit">')
		.then(
			() => true,
			() => false,
		);
	await release(app, 1);
	await expect
		.poll(output)
		.toContain("A page is still saving, so Conductor did not quit");
	const restored = await expect
		.poll(() => status.url())
		.toBe(starting)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect({ quitting, restored }).toEqual({ quitting: true, restored: true });
});

test("a page whose load back onto the backend fails when the backend restarts is loaded again at the next ready", async () => {
	// Arrange
	const { app, page, backendPids, output } = await launchOnFakeBackend({});
	const route = `${new URL(page.url()).origin}/projects/p1?tab=runs`;
	await page.goto(route);
	const opened = app.waitForEvent("window");
	await page.evaluate(() => window.open(location.href));
	const popup = await opened;
	await popup.waitForLoadState();
	await page.evaluate(() => {
		window.name = "main";
	});
	const order = await app.evaluate(({ BrowserWindow }) =>
		Promise.all(
			BrowserWindow.getAllWindows().map((shown) =>
				shown.webContents.executeJavaScript("window.name"),
			),
		),
	);
	const [moved, keeper] = order[0] === "main" ? [page, popup] : [popup, page];
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const state = path.join(scratch, "fake-backend-state");
	await app.evaluate(({ app }) => app.quit());
	await expect.poll(() => moved.url()).toMatch(/^data:/);
	writeFileSync(path.join(state, "hold-page"), "");
	await release(app, 1);
	await expect
		.poll(output)
		.toContain("A page is still saving, so Conductor did not quit");

	// Act
	// The moved page's load is waiting for its answer; the backend stops under it.
	const [first] = backendPids();
	await expect
		.poll(() => fakeBackendEvents())
		.toContain(`${first} held /projects/p1?tab=runs`);
	process.kill(first ?? 0);
	await expect.poll(output).toContain("Backend stopped");
	rmSync(path.join(state, "hold-page"));

	// Assert
	const restored = await expect
		.poll(() => moved.url(), { timeout: 15_000 })
		.toBe(route)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());
	expect(restored).toBe(true);
});

test("a window opened just before a quit, with nothing committed yet, is stopped before the runs are counted", async () => {
	// Arrange
	const { app, page, output } = await launchOnFakeBackend({});
	const home = page.url();
	const other = createHttpServer((_request, response) =>
		response.end("<p>other</p>"),
	);
	servers.add(other);
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	const port = (other.address() as AddressInfo).port;
	const openedKeeper = app.waitForEvent("window");
	await app.evaluate(
		({ BrowserWindow }, address) => void new BrowserWindow().loadURL(address),
		`http://127.0.0.1:${port}/`,
	);
	const keeper = await openedKeeper;
	await keeper.waitForLoadState();
	await keepUntilReleased(keeper);
	// A page with no user gesture cannot keep itself.
	await keeper.mouse.click(1, 1);
	const hold = path.join(scratch, "fake-backend-state", "hold-page");
	writeFileSync(hold, "");
	await page.close();
	// As a second launch does when the main window is closed.
	await app.evaluate(({ app }) => app.emit("second-instance"));
	const otherOrigin = `http://127.0.0.1:${port}`;
	// Playwright reports a window only once it commits, so this reads it in the app.
	const reopenedUrl = () =>
		app.evaluate(
			({ BrowserWindow }, keeperOrigin) =>
				BrowserWindow.getAllWindows()
					.map((shown) => shown.webContents.getURL())
					.find((url) => !url.startsWith(keeperOrigin)),
			otherOrigin,
		);
	const committed = await reopenedUrl();

	// Act
	await app.evaluate(({ app }) => app.quit());
	rmSync(hold);
	const liveWhileQuitting = await expect
		.poll(reopenedUrl, { timeout: 1_500 })
		.toBe(home)
		.then(
			() => true,
			() => false,
		);
	await release(app, 1);
	const calledOff = await expect
		.poll(output, { timeout: 15_000 })
		.toContain("A page is still saving, so Conductor did not quit")
		.then(
			() => true,
			() => false,
		);
	const restored = await expect
		.poll(reopenedUrl, { timeout: 10_000 })
		.toBe(home)
		.then(
			() => true,
			() => false,
		);
	await keeper.evaluate(() => (window as unknown as { saved(): void }).saved());

	// Assert
	expect({
		nothingCommitted: committed === "",
		liveWhileQuitting,
		calledOff,
		restored,
	}).toEqual({
		nothingCommitted: true,
		liveWhileQuitting: false,
		calledOff: true,
		restored: true,
	});
});

test("serves the next launch from the same origin, so the page keeps its storage", async () => {
	// Arrange
	const first = await launch();
	await expectHomePage(first.page);
	const origin = new URL(first.page.url()).origin;
	await first.page.evaluate(() => localStorage.setItem("kept", "yes"));
	await first.app.close();

	// Act
	const second = await launch();
	await expectHomePage(second.page);

	// Assert
	expect(new URL(second.page.url()).origin).toBe(origin);
	expect(await second.page.evaluate(() => localStorage.getItem("kept"))).toBe(
		"yes",
	);
	await second.app.close();
});

test("opens the main window where it was closed", async () => {
	// Arrange
	const first = await launch();
	const moved = await first.app.evaluate(({ BrowserWindow, screen }) => {
		const area = screen.getPrimaryDisplay().workArea;
		const bounds = {
			x: area.x + 20,
			y: area.y + 20,
			width: 1000,
			height: 700,
		};
		BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
		return BrowserWindow.getAllWindows()[0]?.getBounds();
	});
	await first.app.close();
	const { mainWindow } = JSON.parse(
		readFileSync(path.join(first.userData, "preferences.json"), "utf8"),
	);

	// Act
	const second = await launch({}, { preferences: { mainWindow } });
	const reopened = await second.app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]?.getBounds(),
	);
	await second.app.close();

	// Assert
	expect(reopened).toEqual(moved);
});

test("opens the main window at its saved size when its title bar was under a bar at the top of the display", async () => {
	// Arrange
	const probe = await launch();
	const { bounds, workArea } = await probe.app.evaluate(({ screen }) =>
		screen.getPrimaryDisplay(),
	);
	await probe.app.close();
	test.skip(
		workArea.y === bounds.y,
		"The primary display has no menu bar or taskbar at its top",
	);
	const mainWindow = {
		x: workArea.x + 20,
		y: bounds.y + Math.floor((workArea.y - bounds.y) / 2),
		width: 1000,
		height: 700,
	};

	// Act
	const reopened = await launch({}, { preferences: { mainWindow } });
	const opened = await reopened.app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]?.getBounds(),
	);
	await reopened.app.close();

	// Assert
	expect(opened?.width).toBe(mainWindow.width);
});

test("opens the main window at the default size when its title bar was off every display", async () => {
	// Arrange
	const probe = await launch();
	const { area, top } = await probe.app.evaluate(({ screen }) => ({
		area: screen.getPrimaryDisplay().workArea,
		top: Math.min(...screen.getAllDisplays().map(({ bounds }) => bounds.y)),
	}));
	await probe.app.close();
	const mainWindow = {
		x: area.x + 20,
		y: top - 300,
		width: 1000,
		height: 700,
	};

	// Act
	const reopened = await launch({}, { preferences: { mainWindow } });
	const bounds = await reopened.app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]?.getBounds(),
	);
	await reopened.app.close();

	// Assert
	expect(bounds?.width).not.toBe(mainWindow.width);
});

test("a packaged app keeps its projects in the PostgreSQL database its config names, and solves with DuckDB downloading nothing", async () => {
	// desktop.yml sets it to the runner's own server, with PGPASSWORD beside it.
	const url = process.env.DESKTOP_POSTGRESQL_URL;
	if (process.env.CI && packaged !== undefined && url === undefined) {
		throw new Error(
			"desktop.yml starts PostgreSQL before the packaged smoke test",
		);
	}
	test.skip(
		packaged === undefined || url === undefined,
		"Needs DESKTOP_APP_EXECUTABLE and DESKTOP_POSTGRESQL_URL, an empty database",
	);
	// Arrange
	const home = path.join(scratch, "home");
	mkdirSync(home);

	// Act
	const { app, page } = await launch({
		[CONFIG_VARIABLE]: JSON.stringify({
			storage: { warehouse_kind: "POSTGRESQL", warehouse_settings: { url } },
		}),
		TZ_PS_CONDUCTOR_SEED: "1",
		HOME: home,
		USERPROFILE: home,
	});

	// Assert
	await expect(
		page.getByRole("main").getByRole("link", { name: "Demo" }),
	).toBeVisible();
	// A solve's input handover crosses through DuckDB's postgres extension.
	const api = new URL("/api/", page.url());
	const submitted = await page.request.post(
		new URL("projects/Demo/networks/dispatch/runs", api).href,
	);
	expect(submitted.status()).toBe(202);
	const { id } = (await submitted.json()) as { id: string };
	await expect
		.poll(
			async () => {
				const run = await page.request.get(new URL(`runs/${id}`, api).href);
				return ((await run.json()) as { status: string }).status;
			},
			{ timeout: 120_000 },
		)
		.toBe("succeeded");
	expect(existsSync(path.join(home, ".duckdb"))).toBe(false);
	await app.close();
});

test("a first launch shows the welcome over Home, and Skip setup keeps it closed", async () => {
	// Arrange
	const { app, page, userData } = await launch({}, { welcomeShown: false });
	const welcome = page.getByRole("dialog", { name: "Welcome to Conductor" });

	// Act
	await welcome.getByRole("button", { name: "Skip setup" }).click();

	// Assert
	await expect(welcome).toBeHidden();
	await expect
		.poll(() =>
			JSON.parse(readFileSync(path.join(userData, "preferences.json"), "utf8")),
		)
		.toMatchObject({ welcomeShown: true });
	await app.close();
});

test("answers the welcome only in the main window, not in a window the page opens on the same server", async () => {
	// Arrange
	const { app, page } = await launch({}, { welcomeShown: false });
	await expect(
		page.getByRole("dialog", { name: "Welcome to Conductor" }),
	).toBeVisible();
	const opened = app.waitForEvent("window");
	await page.evaluate(() => {
		window.open(window.location.origin, "_blank");
	});
	const popup = await opened;
	await popup.waitForLoadState("domcontentloaded");
	const view = (target: typeof page) =>
		target.evaluate(() =>
			(
				window as { desktop?: { welcome?: { view(): Promise<unknown> } } }
			).desktop?.welcome
				?.view()
				.then(
					() => "answered",
					(error: Error) => error.message,
				),
		);

	// Act
	const inPopup = await view(popup);
	const inMain = await view(page);

	// Assert
	expect(inPopup).toContain("Only Conductor's main window may use the welcome");
	expect(inMain).toBe("answered");
	await app.close();
});

test("gives the page the desktop bridge and no Node", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectHomePage(page);

	// Act
	const seen = await page.evaluate(() => ({
		desktop: {
			updates: Object.keys(
				(window as { desktop?: { updates?: object } }).desktop?.updates ?? {},
			).sort(),
			productTips: Object.keys(
				(window as { desktop?: { productTips?: object } }).desktop
					?.productTips ?? {},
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
			productTips: ["onTokenChange", "stop", "takeStartFailure", "token"],
		},
		require: "undefined",
		process: "undefined",
	});
	await app.close();
});

test("is named for the product, not the package", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectHomePage(page);

	// Act
	const name = await app.evaluate(({ app }) => app.name);

	// Assert
	expect(name).toBe("Conductor");
	await app.close();
});

test("pins its folder to tz-ps-conductor in the app data folder", async () => {
	test.skip(
		process.platform !== "linux",
		"Only Linux lets a test move the app data folder, with XDG_CONFIG_HOME",
	);
	// Arrange
	const appData = path.join(scratch, "config");
	const pinned = path.join(appData, USER_DATA_FOLDER);
	mkdirSync(pinned, { recursive: true });
	const port = await freePort();
	writeFileSync(path.join(pinned, "backend.json"), JSON.stringify({ port }));

	// Act
	const { app, page } = await launch(
		{ XDG_CONFIG_HOME: appData },
		{ userData: null },
	);

	// Assert
	expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(
		path.join(appData, USER_DATA_FOLDER),
	);
	await expect
		.poll(() => page.url())
		.toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/`));
	await app.close();
});

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() =>
				resolve(typeof address === "object" && address ? address.port : 0),
			);
		});
	});
}

test("a second launch focuses the first window", async () => {
	// Arrange
	const { app, page, root, userData } = await launch();
	await expectHomePage(page);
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

test("the Dock icon opens the main window again after it closes while Settings stays open", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only macOS keeps the app running with no main window",
	);
	// Arrange
	const { app, page } = await launchOnFakeBackend({});
	const home = page.url();
	await openSettings(app);
	const mainUrls = () =>
		app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()
				.map((shown) => shown.webContents.getURL())
				.filter((url) => !url.startsWith("file:")),
		);
	await page.close();
	await expect.poll(mainUrls).toEqual([]);

	// Act
	await app.evaluate(({ app }) => app.emit("activate"));

	// Assert
	await expect.poll(mainUrls).toEqual([home]);
	await app.close();
});

test("restarts a crashed backend and offers its log", async () => {
	// Arrange
	const { app, page, root, backendPids } = await launch();
	await expectHomePage(page);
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
	await expectHomePage(page);
	const seen = await app.evaluate(() => {
		const { offered, opened } = globalThis as {
			offered?: string[];
			opened?: string[];
		};
		return { offered, opened };
	});
	expect(seen).toEqual({
		offered: ["Conductor stopped unexpectedly"],
		opened: [path.join(root, "logs")],
	});
	await app.close();
});

test("writes its own lines to desktop.log in the folder Open Logs opens", async () => {
	// Arrange
	const { app, backendPids } = await launchOnFakeBackend({});
	await recordOpenedPaths(app);

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("open-logs")?.click(),
	);

	// Assert
	const [folder] = (await openedPaths(app)) ?? [];
	expect(folder).toBeDefined();
	const file = path.join(folder as string, "desktop.log");
	await expect
		.poll(() => (existsSync(file) ? readFileSync(file, "utf8") : ""))
		.toMatch(
			new RegExp(
				`^\\S+[+-]\\d\\d:\\d\\d INFO Backend ${backendPids()[0]} listening at http://`,
				"m",
			),
		);
	await app.close();
});

test("sends other origins to the system browser, not the window", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectHomePage(page);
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

/** A PATH without these tools. */
function withoutTools(names: readonly string[]): NodeJS.ProcessEnv {
	return asLoginPath(withoutOnPath(names));
}

/** A PATH with this directory first. */
function withFirstOnPath(directory: string): NodeJS.ProcessEnv {
	const key =
		Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ??
		"PATH";
	return asLoginPath({
		[key]: `${directory}${path.delimiter}${process.env[key] ?? ""}`,
	});
}

/** On macOS the app takes the login shell's PATH, so the login shell is a stand-in that
 * has this one. */
function asLoginPath(bare: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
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
	await expectHomePage(page);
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
	await expectHomePage(page);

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

// The payload leaves Calliope out, as the wheel does. A run from source serves the
// backend's own environment, which may hold it.
test("a packaged app offers PyPSA as its only framework", async () => {
	// Arrange
	const { app, page } = await launch();
	await expectHomePage(page);

	// Act
	const frameworks = await json(
		page.request.get(apiUrl(page, "/frameworks")),
		200,
	);

	// Assert
	const names = (frameworks.items as { name: string }[]).map(
		(framework) => framework.name,
	);
	if (packaged === undefined) {
		expect(names).toContain("PyPSA");
	} else {
		expect(names).toEqual(["PyPSA"]);
	}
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
		const seen = globalThis as {
			offered?: string[];
			details?: (string | undefined)[];
			opened?: string[];
		};
		seen.offered = [];
		seen.details = [];
		seen.opened = [];
		dialog.showMessageBox = (async (
			...args: Parameters<typeof dialog.showMessageBox>
		) => {
			const options = args.at(-1) as Electron.MessageBoxOptions;
			seen.offered?.push(options.message);
			seen.details?.push(options.detail);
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

test("an unsigned Mac reports a newer release, opens its download, and offers the newest nightly once switched to nightly", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only a Mac build that is not signed looks for a download rather than installing in place",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [] });
	const { app, page, userData } = await launch({
		[GITHUB_VARIABLE]: github.url,
	});
	test.skip(await runsSignedBuild(app), "A signed build installs in place");
	await expectHomePage(page);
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
				`Conductor ${stable} is available`,
				`Conductor ${nightly} is available`,
			],
			opened: [`${releasePage}/v${stable}`, `${releasePage}/v${nightly}`],
		});
	expect(
		JSON.parse(readFileSync(path.join(userData, "preferences.json"), "utf8")),
	).toEqual({ updateChannel: "nightly", welcomeShown: true });
	await app.close();
});

test("an unsigned Mac shows one dialog when Check for Updates finds a release, saying to download it once", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only a Mac build that is not signed looks for a download rather than installing in place",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [] });
	const { app, page } = await launch({ [GITHUB_VARIABLE]: github.url });
	test.skip(await runsSignedBuild(app), "A signed build installs in place");
	await expectHomePage(page);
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
		`Conductor ${stable} is available`,
	]);
	expect(
		await app.evaluate(
			() => (globalThis as { details?: (string | undefined)[] }).details,
		),
	).toEqual([
		`This copy of Conductor is unsigned, so it cannot install updates. Download ${stable} once and replace the app. Later versions install themselves.`,
	]);
	await app.close();
});

test("on macOS checks for updates without running gh or sending a token", async () => {
	test.skip(
		process.platform !== "darwin",
		"Only macOS reaches GitHub from an unpackaged build",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [] });
	const gh = installFailingGh(path.join(scratch, "gh-bin"));
	const { app, page } = await launch({
		[GITHUB_VARIABLE]: github.url,
		GH_TOKEN: "gho_fakeTokenTheUpdateCheckMustNotSend",
		GITHUB_TOKEN: "ghp_fakeTokenTheUpdateCheckMustNotSend",
		...withFirstOnPath(gh.directory),
	});
	await expectHomePage(page);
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
	expect(gh.ran()).toBe(false);
	expect(github.requests.length).toBeGreaterThan(0);
	expect(
		github.requests.filter((request) => request.sentAuthorization),
	).toEqual([]);
	await app.close();
});

test("Help → Open Logs opens the log folder", async () => {
	// Arrange
	const { app, page, root } = await launch();
	await expectHomePage(page);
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

test("a build that cannot update itself says so on Check for Updates and links the releases page", async () => {
	test.skip(
		process.platform === "darwin" ||
			(process.platform === "win32" && packaged !== undefined),
		"A packaged Windows app installs in place, and a Mac build looks for a download or installs in place",
	);
	// Arrange
	github = await startFakeGitHub({ releases: [] });
	const { app, page } = await launch({ [GITHUB_VARIABLE]: github.url });
	await expectHomePage(page);
	await recordDialogs(app);

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("check-for-updates")?.click(),
	);

	// Assert
	await expect
		.poll(() => recorded(app))
		.toEqual({
			offered: ["Conductor cannot check for updates"],
			opened: [`${github.url}/${OWNER}/${REPO}/releases`],
		});
	expect(
		await app.evaluate(
			() => (globalThis as { details?: (string | undefined)[] }).details,
		),
	).toEqual([
		"This build cannot update itself. New versions are on the releases page.",
	]);
	expect(await updateState(page)).toMatchObject({ status: "unavailable" });
	await expectHomePage(page);
	await app.close();
});

const fakeBackend = path.join(
	import.meta.dirname,
	"fixtures",
	"fake-backend.mjs",
);
const GB = 1e9;

function settingsFile(): string {
	return path.join(scratch, "config.json");
}

function readSettingsFile(): unknown {
	return JSON.parse(readFileSync(settingsFile(), "utf8"));
}

function fakeBackendEnvironment(): NodeJS.ProcessEnv {
	test.skip(
		process.platform === "win32",
		"The stand-in backend is a script, which Windows will not run as a backend",
	);
	const command = path.join(scratch, "fake-backend");
	writeFileSync(
		command,
		`#!/bin/sh\nexec '${process.execPath}' '${fakeBackend}' "$@"\n`,
		{ mode: 0o755 },
	);
	const state = path.join(scratch, "fake-backend-state");
	mkdirSync(state, { recursive: true });
	return { [BACKEND_VARIABLE]: command, FAKE_BACKEND_STATE: state };
}

/** The app on the fake backend, with its config document at `settingsFile()`. */
async function launchOnFakeBackend(
	document: unknown,
	extra: NodeJS.ProcessEnv = {},
): Promise<Launched> {
	writeFileSync(settingsFile(), JSON.stringify(document));
	const launched = await launch({
		...fakeBackendEnvironment(),
		[CONFIG_VARIABLE]: settingsFile(),
		...extra,
	});
	await expect.poll(() => launched.backendPids().length).toBe(1);
	await expect(launched.page.getByText("fake backend")).toBeVisible();
	return launched;
}

/** Opens the window, once it shows the document, on `tab`. */
async function openSettings(
	app: ElectronApplication,
	tab:
		| "Storage"
		| "Solving"
		| "Diagnostics"
		| "Advanced"
		| "AI Agents" = "Storage",
): Promise<Page> {
	const known = new Set(app.windows());
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("settings")?.click(),
	);
	await expect
		.poll(() => app.windows().filter((shown) => !known.has(shown)).length)
		.toBe(1);
	const settings = app.windows().find((shown) => !known.has(shown)) as Page;
	await expect(
		settings.getByLabel("Data folder", { exact: true }),
	).not.toHaveValue("");
	if (tab !== "Storage") {
		await settings.getByRole("tab", { name: tab }).click();
	}
	return settings;
}

/** Every page the main window showed, a status page as its text. */
function recordShown(page: Page): string[] {
	const shown: string[] = [];
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame()) {
			const url = frame.url();
			shown.push(
				url.startsWith("data:")
					? decodeURIComponent(url).replace(/<[^>]*>/g, " ")
					: url,
			);
		}
	});
	return shown;
}

test("Settings… opens one settings window, and opening it again focuses that window", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app);
	const id = await app.evaluate(({ BrowserWindow }) => {
		const shown = BrowserWindow.getAllWindows().find(
			(candidate) => candidate.getTitle() === "Settings",
		);
		shown?.minimize();
		return shown?.id;
	});
	const minimized = await expect
		.poll(
			() =>
				app.evaluate(
					({ BrowserWindow }, shown) =>
						BrowserWindow.fromId(shown ?? 0)?.isMinimized(),
					id,
				),
			{ timeout: 5_000 },
		)
		.toBe(true)
		.then(
			() => true,
			() => false,
		);
	if (!minimized) {
		expect(
			process.platform,
			"minimize failed on a desktop with a window manager",
		).toBe("linux");
	}

	// Act
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("settings")?.click(),
	);

	// Assert
	const item = await app.evaluate(({ Menu }) => {
		const found = Menu.getApplicationMenu()?.getMenuItemById("settings");
		return { label: found?.label, accelerator: found?.accelerator };
	});
	expect(item).toEqual({ label: "Settings…", accelerator: "CmdOrCtrl+," });
	await expect
		.poll(() =>
			app.evaluate(
				({ BrowserWindow }, shown) => ({
					windows: BrowserWindow.getAllWindows().length,
					minimized: BrowserWindow.fromId(shown ?? 0)?.isMinimized(),
				}),
				id,
			),
		)
		.toEqual({ windows: 2, minimized: false });
	await settings.waitForTimeout(500);
	expect(
		await app.evaluate(
			({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
		),
	).toBe(2);
	await expect(settings.getByRole("tab")).toHaveText([
		"Storage",
		"Solving",
		"Diagnostics",
		"Advanced",
		"AI Agents",
	]);
	await expect(settings.getByRole("tab", { name: "Storage" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await app.close();
});

test("Settings… opens no window once a quit has started", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});

	// Act
	const after = await app.evaluate(({ app, BrowserWindow, Menu }) => {
		app.quit();
		const settings = Menu.getApplicationMenu()?.getMenuItemById("settings");
		settings?.click();
		return {
			settings: settings !== null && settings !== undefined,
			windows: BrowserWindow.getAllWindows().length,
		};
	});
	await app.close();

	// Assert
	expect(after).toEqual({ settings: true, windows: 1 });
});

test("the Solving tab shows the memory for solves as a share of the machine's, and what each solve may use", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		compute: { solve_memory_fraction: 0.5 },
	});
	const memory = totalmem();
	const settings = await openSettings(app, "Solving");

	// Act
	await settings.getByLabel("Solves at once").fill("2");

	// Assert
	await expect(settings.getByLabel("Memory for all solves")).toHaveValue("50");
	await expect(
		settings.getByText(`% of ${(memory / GB).toFixed(1)} GB`),
	).toBeVisible();
	const each = calculateSolveMemory(
		{ memoryBytes: memory, solves: 2 },
		0.5,
	).solveBytes;
	await expect(
		settings.getByText(
			`Each solve may use up to ${(each / GB).toFixed(1)} GB.`,
		),
	).toBeVisible();
	await app.close();
});

test("a hand-set limit shows as fixed, and Use a share of memory brings the share back", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		compute: { solve_memory_limit_bytes: 6 * GB },
	});
	const settings = await openSettings(app, "Solving");
	await expect(
		settings.getByText("6.0 GB per solve, set in the config file"),
	).toBeVisible();
	await expect(settings.getByLabel("Memory for all solves")).toBeHidden();
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();

	// Act
	await settings.getByRole("button", { name: "Use a share of memory" }).click();

	// Assert
	await expect(settings.getByLabel("Memory for all solves")).toHaveValue("80");
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeEnabled();
	await app.close();
});

test("No limit is the default, warns that a solve may use swap, and runs one solve at a time", async () => {
	// Act
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "Solving");

	// Assert
	await expect(settings.locator("#unlimited")).toHaveText("No limit");
	await expect(settings.locator("#unlimited")).toHaveAccessibleDescription(
		"A large solve may use swap and take a long time.",
	);
	await expect(settings.getByLabel("Solves at once")).toHaveValue("1");
	await expect(settings.getByLabel("Solves at once")).toBeDisabled();
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();
	await app.close();
});

test("No limit chosen over a share runs one solve at a time, and saves the choice", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		durable: { worker_concurrency: 2 },
	});
	const settings = await openSettings(app, "Solving");
	await expect(settings.getByText(/^Each solve may use up to/)).toBeVisible();

	// Act
	await settings.getByRole("button", { name: "No limit" }).click();

	// Assert
	await expect(settings.getByLabel("Memory for all solves")).toBeHidden();
	await expect(settings.locator("#unlimited")).toHaveText("No limit");
	await expect(settings.locator("#unlimited")).toHaveAccessibleDescription(
		"A large solve may use swap and take a long time.",
	);
	await expect(settings.getByText(/^Each solve may use up to/)).toBeHidden();
	await expect(settings.getByLabel("Solves at once")).toHaveValue("1");
	await expect(settings.getByLabel("Solves at once")).toBeDisabled();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await expect.poll(readSettingsFile).toEqual({
		compute: { solve_memory_unlimited: true },
	});
	await app.close();
});

test("a file whose no limit is not a boolean shows the refusal, and Use a share of memory removes it", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		compute: { solve_memory_unlimited: "true" },
		durable: { worker_concurrency: 1 },
	});
	const settings = await openSettings(app, "Solving");
	await expect(settings.locator("#unlimited")).toHaveAccessibleDescription(
		"Use true or false",
	);

	// Act
	await settings.getByRole("button", { name: "Use a share of memory" }).click();
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(readSettingsFile).toEqual({
		compute: { solve_memory_unlimited: false },
		durable: { worker_concurrency: 1 },
	});
	await app.close();
});

test("a file with no limit shows it, and Use a share of memory brings the share back", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		compute: { solve_memory_unlimited: true },
	});
	const settings = await openSettings(app, "Solving");
	await expect(settings.locator("#unlimited")).toHaveText("No limit");
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();

	// Act
	await settings.getByRole("button", { name: "Use a share of memory" }).click();

	// Assert
	await expect(settings.getByLabel("Memory for all solves")).toHaveValue("80");
	await expect(settings.getByText(/^Each solve may use up to/)).toBeVisible();
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeEnabled();
	await app.close();
});

test("Save is disabled until something changes, and a share out of range is refused on its control", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		durable: { worker_concurrency: 2 },
	});
	const settings = await openSettings(app, "Solving");
	const save = settings.getByRole("button", { name: "Save and apply" });
	const share = settings.getByLabel("Memory for all solves");
	await expect(save).toBeDisabled();

	// Act
	await share.fill("5");

	// Assert
	await expect(share).toHaveAttribute("aria-invalid", "true");
	await expect(share).toHaveAccessibleDescription("Use 10% to 95%");
	await expect(save).toBeDisabled();
	await share.fill("50");
	await expect(share).not.toHaveAttribute("aria-invalid");
	await expect(save).toBeEnabled();
	await share.fill("80");
	await expect(save).toBeDisabled();
	await app.close();
});

test("with solves queued or running, Save warns with the count and restarts only on Restart now", async () => {
	// Arrange
	const { app, page, backendPids } = await launchOnFakeBackend(
		{},
		{ FAKE_BACKEND_RUNS: "queued,running,succeeded" },
	);
	const origin = new URL(page.url()).origin;
	const shown = recordShown(page);
	const settings = await openSettings(app, "Solving");
	await settings.getByRole("button", { name: "Use a share of memory" }).click();
	const save = settings.getByRole("button", { name: "Save and apply" });
	await save.click();
	const warning = settings.getByRole("alertdialog");
	await expect(warning).toContainText("2 solves are running.");
	await warning.getByRole("button", { name: "Cancel" }).click();
	await expect(warning).toBeHidden();
	expect(readSettingsFile()).toEqual({});
	expect(backendPids()).toHaveLength(1);

	// Act
	await save.click();
	await warning.getByRole("button", { name: "Apply now" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(page.getByText("fake backend")).toBeVisible();
	expect(new URL(page.url()).origin).toBe(origin);
	expect(shown.some((text) => text.includes("Applying settings…"))).toBe(true);
	expect(readSettingsFile()).toEqual({
		compute: { solve_memory_unlimited: false },
	});
	await expect.poll(() => app.windows().length).toBe(1);
	await app.close();
});

function fakeBackendEvents(): string {
	try {
		return readFileSync(
			path.join(scratch, "fake-backend-state", "events"),
			"utf8",
		);
	} catch {
		return "";
	}
}

/** The config document each fake backend started on, in order. */
function documentsStarted(): unknown[] {
	return readFileSync(
		path.join(scratch, "fake-backend-state", "events"),
		"utf8",
	)
		.split("\n")
		.map((line) => /^\d+ document (.*)$/.exec(line)?.[1])
		.filter((document) => document !== undefined)
		.map((document) => JSON.parse(document));
}

test("Apply when they finish writes the settings, shows them waiting, and restarts once the solves finish", async () => {
	// Arrange
	const { app, page, backendPids } = await launchOnFakeBackend(
		{},
		{ FAKE_BACKEND_RUNS: "queued,running" },
	);
	const origin = new URL(page.url()).origin;
	const settings = await openSettings(app, "Solving");
	await settings.getByRole("button", { name: "Use a share of memory" }).click();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	const warning = settings.getByRole("alertdialog");
	await expect(warning.getByRole("button")).toHaveText([
		"Cancel",
		"Apply when they finish",
		"Apply now",
	]);

	// Act
	await warning.getByRole("button", { name: "Apply when they finish" }).click();

	// Assert
	await expect(settings.locator("#pending")).toHaveText(
		"Settings are waiting to apply. 2 solves are running.",
		{ timeout: 5_000 },
	);
	expect(readSettingsFile()).toEqual({
		compute: { solve_memory_unlimited: false },
	});
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();
	expect(backendPids()).toHaveLength(1);
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(settings.locator("#pending")).toBeHidden();
	await expect(page.getByText("fake backend")).toBeVisible();
	expect(new URL(page.url()).origin).toBe(origin);
	expect(documentsStarted().at(-1)).toMatchObject({
		compute: { solve_memory_unlimited: false },
		durable: { worker_concurrency: 1 },
	});
	await app.close();
});

test("a save the backend refuses is rolled back, and the window says why", async () => {
	// Arrange
	const { app, page, backendPids } = await launchOnFakeBackend(
		{ other: { kept: true }, durable: { worker_concurrency: 2 } },
		{ FAKE_BACKEND_REFUSE: "durable.worker_concurrency=1" },
	);
	const origin = new URL(page.url()).origin;
	const settings = await openSettings(app, "Solving");
	await settings.getByLabel("Solves at once").fill("1");

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect(settings.getByRole("alert")).toHaveText(
		"The server refused the new Solves at once, so Conductor went back to the previous settings.",
	);
	expect(readSettingsFile()).toEqual({
		other: { kept: true },
		durable: { worker_concurrency: 2 },
	});
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(page.getByText("fake backend")).toBeVisible();
	expect(new URL(page.url()).origin).toBe(origin);
	await app.close();
});

test("a pending save the backend refuses once the solves finish is rolled back, and a message box says why when the window is closed", async () => {
	// Arrange
	const { app, page, backendPids } = await launchOnFakeBackend(
		{ other: { kept: true }, durable: { worker_concurrency: 2 } },
		{
			FAKE_BACKEND_RUNS: "running",
			FAKE_BACKEND_REFUSE: "durable.worker_concurrency=1",
		},
	);
	await app.evaluate(({ dialog }) => {
		const seen = globalThis as { shown?: Electron.MessageBoxOptions[] };
		seen.shown = [];
		dialog.showMessageBox = (async (
			...args: Parameters<typeof dialog.showMessageBox>
		) => {
			seen.shown?.push(args.at(-1) as Electron.MessageBoxOptions);
			return { response: 0, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
	});
	const settings = await openSettings(app, "Solving");
	await settings.getByLabel("Solves at once").fill("1");
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Apply when they finish" })
		.click();
	await expect(settings.locator("#pending")).toContainText("waiting to apply", {
		timeout: 5_000,
	});
	await settings.close();

	// Act
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");

	// Assert
	await expect
		.poll(
			() =>
				app.evaluate(
					() =>
						(globalThis as { shown?: Electron.MessageBoxOptions[] }).shown ??
						[],
				),
			{ timeout: 30_000 },
		)
		.toEqual([
			expect.objectContaining({
				message: "Conductor could not apply the settings",
				detail:
					"The server refused the new Solves at once, so Conductor went back to the previous settings.",
			}),
		]);
	expect(readSettingsFile()).toEqual({
		other: { kept: true },
		durable: { worker_concurrency: 2 },
	});
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(page.getByText("fake backend")).toBeVisible();
	await app.close();
});

test("settings given inline in TZ_PS_CONDUCTOR_CONFIG show read-only", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend(
		{},
		{
			[CONFIG_VARIABLE]: JSON.stringify({ durable: { worker_concurrency: 1 } }),
		},
	);

	// Act
	const settings = await openSettings(app, "Solving");

	// Assert
	await expect(settings.getByRole("note")).toContainText(CONFIG_VARIABLE);
	await expect(settings.getByLabel("Solves at once")).toHaveValue("1");
	await expect(settings.getByLabel("Solves at once")).toBeDisabled();
	await expect(settings.getByLabel("Memory for all solves")).toBeDisabled();
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();
	await app.close();
});

test("a settings file that cannot be read shows read-only, with its error, and opens in an editor", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	writeFileSync(settingsFile(), "{ not json");
	await app.evaluate(({ shell }) => {
		const seen = globalThis as { opened?: string[] };
		seen.opened = [];
		shell.openPath = async (opened: string) => {
			seen.opened?.push(opened);
			return "";
		};
	});
	const settings = await openSettings(app, "Solving");

	// Act
	await settings.getByRole("button", { name: "Open in editor" }).click();

	// Assert
	await expect(settings.getByRole("note")).toContainText(settingsFile());
	await expect(settings.getByRole("note")).toContainText("JSON");
	await expect(settings.getByLabel("Solves at once")).toBeDisabled();
	await expect
		.poll(() =>
			app.evaluate(() => (globalThis as { opened?: string[] }).opened),
		)
		.toEqual([settingsFile()]);
	await app.close();
});

test("Save and apply runs the real backend with the new settings, on the same origin", async () => {
	// Arrange
	writeFileSync(settingsFile(), "{}");
	const { app, page, backendPids } = await launch({
		[CONFIG_VARIABLE]: settingsFile(),
	});
	await expectHomePage(page);
	const origin = new URL(page.url()).origin;
	const settings = await openSettings(app, "Solving");

	// Act
	await settings.getByRole("button", { name: "Use a share of memory" }).click();
	await settings.getByLabel("Solves at once").fill("2");
	await settings.getByLabel("Memory for all solves").fill("50");
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	await expectHomePage(page);
	expect(new URL(page.url()).origin).toBe(origin);
	expect(readSettingsFile()).toEqual({
		compute: { solve_memory_fraction: 0.5, solve_memory_unlimited: false },
		durable: { worker_concurrency: 2 },
	});
	await app.close();
});

const FILE_MANAGER =
	process.platform === "darwin"
		? "Finder"
		: process.platform === "win32"
			? "Explorer"
			: "Files";

/** The folder the next Change… picks. */
async function chooseFolder(app: ElectronApplication, folder: string) {
	await app.evaluate(({ dialog }, chosen) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [chosen],
		})) as typeof dialog.showOpenDialog;
	}, folder);
}

async function recordOpenedPaths(app: ElectronApplication) {
	await app.evaluate(({ shell }) => {
		const seen = globalThis as { opened?: string[] };
		seen.opened = [];
		shell.openPath = async (opened: string) => {
			seen.opened?.push(opened);
			return "";
		};
		shell.showItemInFolder = (shown: string) => {
			seen.opened?.push(shown);
		};
	});
}

function openedPaths(app: ElectronApplication) {
	return app.evaluate(() => (globalThis as { opened?: string[] }).opened);
}

// Locks, SQLite's -journal, -wal and -shm files, and the record of the served URL come
// and go with the backend that holds them.
const TRANSIENT_FILE =
	/(?:\.lock|-journal|-wal|-shm|served-url\.(?:json|tmp))$/;

function listFiles(folder: string): string[] {
	return readdirSync(folder, { recursive: true, encoding: "utf8" })
		.filter((name) => !TRANSIENT_FILE.test(name))
		.sort();
}

/** The sentence for the pin of this platform, as the dialog words it. */
function gurobiTerms(): string {
	const pin = findGurobiPin(process.platform, process.arch);
	return `This downloads Gurobi (gurobipy ${pin?.version}, about ${Math.round((pin?.sizeBytes ?? 0) / 1e6)} MB) from PyPI. Your Gurobi licence and Gurobi's terms apply.`;
}

function skipWithoutGurobiPin() {
	test.skip(
		findGurobiPin(process.platform, process.arch) === undefined,
		"No Gurobi wheel is pinned for this platform",
	);
}

function gurobiPin(): WheelPin {
	return findGurobiPin(process.platform, process.arch) as WheelPin;
}

/** A stand-in for the install that makes the pinned folder. */
function writeGurobiStandIn(install = installsAtOnce()): string {
	const standIn = path.join(scratch, "gurobi-stand-in.mjs");
	writeFileSync(standIn, install);
	return standIn;
}

function installsAtOnce(): string {
	return `import { mkdirSync } from "node:fs";
import path from "node:path";
export async function install({ solversFolder, onProgress }) {
	const folder = path.join(solversFolder, ${JSON.stringify(gurobiFolderName(gurobiPin()))});
	mkdirSync(path.join(folder, "gurobipy"), { recursive: true });
	onProgress?.({ receivedBytes: 1, totalBytes: 2 });
	return { outcome: "installed", folder };
}
`;
}

/** The next Add… confirms, and chooses `licence`. */
async function chooseGurobiLicence(app: ElectronApplication, licence: string) {
	await app.evaluate(({ dialog }, chosen) => {
		const seen = globalThis as { messages?: unknown[] };
		seen.messages = [];
		dialog.showMessageBox = (async (
			...args: Parameters<typeof dialog.showMessageBox>
		) => {
			seen.messages?.push(args.at(-1));
			return { response: 1, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [chosen],
		})) as typeof dialog.showOpenDialog;
	}, licence);
}

/** An installed Gurobi in the app's own solvers folder, and its licence file. */
function installedGurobi(
	name = gurobiFolderName(gurobiPin()),
	licenceExists = true,
): { folder: string; licence: string } {
	const userData = path.join(scratch, "user-data");
	mkdirSync(userData, { recursive: true });
	const folder = path.join(realpathSync(userData), "solvers", name);
	mkdirSync(path.join(folder, "gurobipy"), { recursive: true });
	const licence = path.join(scratch, "gurobi.lic");
	if (licenceExists) {
		writeFileSync(licence, "licence");
	}
	return { folder, licence };
}

test("Add Gurobi… installs into the solvers folder, and Save writes both keys and restarts the backend once", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const standIn = writeGurobiStandIn();
	const licence = path.join(scratch, "gurobi.lic");
	writeFileSync(licence, "licence");
	const { app, page, backendPids, userData } = await launchOnFakeBackend(
		{ other: { kept: true } },
		{ [GUROBI_STAND_IN_VARIABLE]: standIn },
	);
	await chooseGurobiLicence(app, licence);
	const settings = await openSettings(app, "Solving");
	await expect(settings.locator("#gurobi-status")).toHaveText("Not added");

	// Act
	await settings.getByRole("button", { name: "Add Gurobi…" }).click();
	await expect(settings.locator("#gurobi-status")).toHaveText(
		`${gurobiPin().version} · ${licence}`,
	);
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	const messages = await app.evaluate(
		() => (globalThis as { messages?: unknown[] }).messages,
	);
	expect(messages).toEqual([
		expect.objectContaining({
			detail: gurobiTerms(),
			buttons: ["Cancel", "Choose licence file…"],
		}),
	]);
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(page.getByText("fake backend")).toBeVisible();
	const folder = path.join(
		realpathSync(userData),
		"solvers",
		gurobiFolderName(gurobiPin()),
	);
	expect(readSettingsFile()).toEqual({
		other: { kept: true },
		gurobi: { package_path: folder, licence_file: licence },
	});
	expect(existsSync(path.join(folder, "gurobipy"))).toBe(true);
	await app.close();
});

test("a deferred Gurobi save whose restart rolls back keeps the downloaded Gurobi staged, with Save enabled", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const licence = path.join(scratch, "gurobi.lic");
	writeFileSync(licence, "licence");
	const { app } = await launchOnFakeBackend(
		{ other: { kept: true } },
		{
			FAKE_BACKEND_RUNS: "running",
			FAKE_BACKEND_REFUSE: `gurobi.licence_file=${licence}`,
			[GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn(),
		},
	);
	await chooseGurobiLicence(app, licence);
	const settings = await openSettings(app, "Solving");
	const status = settings.locator("#gurobi-status");
	await settings.getByRole("button", { name: "Add Gurobi…" }).click();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Apply when they finish" })
		.click();
	await expect(settings.locator("#pending")).toBeVisible({ timeout: 5_000 });

	// Act
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");

	// Assert
	await expect(settings.getByRole("alert")).toHaveText(
		"The server refused the new Gurobi, so Conductor went back to the previous settings.",
		{ timeout: 30_000 },
	);
	expect(readSettingsFile()).toEqual({ other: { kept: true } });
	await expect(status).toHaveText(`${gurobiPin().version} · ${licence}`);
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeEnabled();
	await app.close();
});

test("Remove offers Undo instead of Add, and Remove then Save deletes the gurobi section and the installed folder", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { folder, licence } = installedGurobi();
	const { app, backendPids } = await launchOnFakeBackend(
		{
			other: { kept: true },
			gurobi: { package_path: folder, licence_file: licence },
		},
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);
	const settings = await openSettings(app, "Solving");
	const status = settings.locator("#gurobi-status");
	await expect(status).toHaveText(`${gurobiPin().version} · ${licence}`);

	// Act
	await settings.getByRole("button", { name: "Remove" }).click();
	await expect(status).toHaveText("Not added");
	await expect(
		settings.getByRole("button", { name: "Add Gurobi…" }),
	).toBeHidden();
	await settings.getByRole("button", { name: "Undo" }).click();
	await expect(status).toHaveText(`${gurobiPin().version} · ${licence}`);
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();
	await settings.getByRole("button", { name: "Remove" }).click();
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	expect(readSettingsFile()).toEqual({ other: { kept: true } });
	await expect.poll(() => existsSync(folder)).toBe(false);
	await app.close();
});

const LICENCE_MISSING = "The licence file is missing. Gurobi is not offered.";

test("says the licence file is missing, and Change licence… to an existing file clears it and enables Save", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { folder, licence } = installedGurobi(undefined, false);
	const { app } = await launchOnFakeBackend(
		{ gurobi: { package_path: folder, licence_file: licence } },
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);
	const chosen = path.join(scratch, "other.lic");
	writeFileSync(chosen, "licence");
	await chooseGurobiLicence(app, chosen);
	const settings = await openSettings(app, "Solving");
	const save = settings.getByRole("button", { name: "Save and apply" });
	await expect(settings.getByText(LICENCE_MISSING)).toBeVisible();
	await expect(save).toBeDisabled();

	// Act
	await settings.getByRole("button", { name: "Change licence…" }).click();

	// Assert
	await expect(settings.getByText(LICENCE_MISSING)).toBeHidden();
	await expect(save).toBeEnabled();
	await app.close();
});

test("Update Gurobi installs the pinned version, and Save names the new folder with the same licence and deletes the old one", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const old = installedGurobi("gurobipy-13.0.0-cp313");
	const { app, backendPids, userData } = await launchOnFakeBackend(
		{ gurobi: { package_path: old.folder, licence_file: old.licence } },
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);
	const settings = await openSettings(app, "Solving");
	await expect(settings.locator("#gurobi-status")).toHaveText(
		`13.0.0 · ${old.licence}`,
	);

	// Act
	await settings.getByRole("button", { name: "Update Gurobi" }).click();
	await expect(settings.locator("#gurobi-status")).toHaveText(
		`${gurobiPin().version} · ${old.licence}`,
	);
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	const fresh = path.join(
		realpathSync(userData),
		"solvers",
		gurobiFolderName(gurobiPin()),
	);
	expect(readSettingsFile()).toEqual({
		gurobi: { package_path: fresh, licence_file: old.licence },
	});
	await expect.poll(() => existsSync(old.folder)).toBe(false);
	expect(existsSync(fresh)).toBe(true);
	await app.close();
});

test("Add Gurobi… is disabled while a deferred Remove waits, and enabled once it applies, with an unsaved edit kept throughout", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { folder, licence } = installedGurobi();
	const { app, backendPids } = await launchOnFakeBackend(
		{ gurobi: { package_path: folder, licence_file: licence } },
		{
			FAKE_BACKEND_RUNS: "queued,running",
			[GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn(),
		},
	);
	const settings = await openSettings(app, "Solving");
	await settings.getByRole("button", { name: "Remove" }).click();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Apply when they finish" })
		.click();
	const add = settings.getByRole("button", { name: "Add Gurobi…" });
	await expect(settings.locator("#pending")).toBeVisible({ timeout: 5_000 });
	await expect(add).toBeVisible();
	await expect(add).toBeDisabled();
	await settings.getByRole("tab", { name: "Advanced" }).click();
	await settings.getByLabel("Tries").fill("5");
	// The pending restart counts the runs again every 10 s.
	await settings.waitForTimeout(11_000);
	await expect(settings.getByLabel("Tries")).toHaveValue("5");
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeEnabled();

	// Act
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(settings.locator("#pending")).toBeHidden();
	await settings.getByRole("tab", { name: "Solving" }).click();
	await expect(add).toBeEnabled();
	await expect(settings.getByLabel("Tries")).toHaveValue("5");
	await app.close();
});

test("Undo puts back a licence chosen before Remove, with Save still enabled", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { folder, licence } = installedGurobi();
	const { app } = await launchOnFakeBackend(
		{ gurobi: { package_path: folder, licence_file: licence } },
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);
	const chosen = path.join(scratch, "other.lic");
	writeFileSync(chosen, "licence");
	await chooseGurobiLicence(app, chosen);
	const settings = await openSettings(app, "Solving");
	await settings.getByRole("button", { name: "Change licence…" }).click();
	await settings.getByRole("button", { name: "Remove" }).click();

	// Act
	await settings.getByRole("button", { name: "Undo" }).click();

	// Assert
	await expect(settings.locator("#gurobi-status")).toHaveText(
		`${gurobiPin().version} · ${chosen}`,
	);
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeEnabled();
	await app.close();
});

test("Update Gurobi keeps the missing-licence note when the licence path is unchanged", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const old = installedGurobi("gurobipy-13.0.0-cp313", false);
	const { app } = await launchOnFakeBackend(
		{ gurobi: { package_path: old.folder, licence_file: old.licence } },
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);
	const settings = await openSettings(app, "Solving");

	// Act
	await settings.getByRole("button", { name: "Update Gurobi" }).click();

	// Assert
	await expect(settings.locator("#gurobi-status")).toHaveText(
		`${gurobiPin().version} · ${old.licence}`,
	);
	await expect(settings.getByText(LICENCE_MISSING)).toBeVisible();
	await app.close();
});

test("shows the version alone for a section with no licence file", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { folder } = installedGurobi();
	const { app } = await launchOnFakeBackend(
		{ gurobi: { package_path: folder } },
		{ [GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn() },
	);

	// Act
	const settings = await openSettings(app, "Solving");

	// Assert
	await expect(settings.locator("#gurobi-status")).toHaveText(
		gurobiPin().version,
	);
	await app.close();
});

test("a running download disables Save, leaves the config alone, and ends on Cancel or when the window closes", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const marker = path.join(scratch, "aborted");
	const standIn = writeGurobiStandIn(`import { appendFileSync } from "node:fs";
export async function install({ onProgress, signal }) {
	onProgress?.({ receivedBytes: 1_000_000, totalBytes: 2_000_000 });
	await new Promise((resolve) => signal.addEventListener("abort", resolve));
	appendFileSync(${JSON.stringify(marker)}, "aborted\\n");
	return { outcome: "cancelled" };
}
`);
	const licence = path.join(scratch, "gurobi.lic");
	writeFileSync(licence, "licence");
	const { app } = await launchOnFakeBackend(
		{ other: { kept: true } },
		{ [GUROBI_STAND_IN_VARIABLE]: standIn },
	);
	await chooseGurobiLicence(app, licence);
	const settings = await openSettings(app, "Solving");
	const status = settings.locator("#gurobi-status");
	const save = settings.getByRole("button", { name: "Save and apply" });
	const aborted = () =>
		existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n") : [];

	await settings.getByRole("button", { name: "Use a share of memory" }).click();
	await expect(save).toBeEnabled();

	// Act
	await settings.getByRole("button", { name: "Add Gurobi…" }).click();
	await expect(status).toHaveText("Downloading… 1.0 of 2.0 MB");
	const whileRunning = {
		save: await save.isDisabled(),
		config: readSettingsFile(),
	};
	await settings.getByRole("button", { name: "Cancel download" }).click();
	await expect(status).toHaveText("Not added");
	const afterCancel = { save: await save.isDisabled(), aborted: aborted() };
	await settings.getByRole("button", { name: "Add Gurobi…" }).click();
	await expect(status).toHaveText("Downloading… 1.0 of 2.0 MB");
	await settings.close();

	// Assert
	expect(whileRunning).toEqual({
		save: true,
		config: { other: { kept: true } },
	});
	expect(afterCancel).toEqual({ save: false, aborted: ["aborted"] });
	await expect.poll(aborted).toEqual(["aborted", "aborted"]);
	await app.close();
});

test("the Gurobi buttons are inactive while the warning about running solves is up", async () => {
	// Arrange
	skipWithoutGurobiPin();
	const { app } = await launchOnFakeBackend(
		{},
		{
			FAKE_BACKEND_RUNS: "queued,running,succeeded",
			[GUROBI_STAND_IN_VARIABLE]: writeGurobiStandIn(),
		},
	);
	const settings = await openSettings(app, "Solving");
	await settings.getByRole("button", { name: "Use a share of memory" }).click();

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect(settings.getByRole("alertdialog")).toContainText("2 solves");
	await expect(
		settings.getByRole("button", { name: "Add Gurobi…" }),
	).toBeDisabled();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Cancel" })
		.click();
	await expect(
		settings.getByRole("button", { name: "Add Gurobi…" }),
	).toBeEnabled();
	await app.close();
});

test("Change… switches the storage folder: the backend serves from the new one, the old one is untouched, and Open Logs opens the new one's logs", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const fresh = path.join(scratch, "new");
	mkdirSync(fresh);
	writeFileSync(
		settingsFile(),
		JSON.stringify({ storage: { root_path: old } }),
	);
	const { app, page, backendPids } = await launch({
		[ROOT_VARIABLE]: undefined,
		[CONFIG_VARIABLE]: settingsFile(),
	});
	await expectHomePage(page);
	const origin = new URL(page.url()).origin;
	const settings = await openSettings(app);
	await expect(settings.getByLabel("Data folder", { exact: true })).toHaveValue(
		old,
	);
	await chooseFolder(app, fresh);
	await settings.getByRole("button", { name: "Change…" }).click();
	await expect(
		settings.getByText(
			`Conductor does not move your data. It stays in ${old}.`,
		),
	).toBeVisible();
	const before = listFiles(old);

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	await expectHomePage(page);
	expect(new URL(page.url()).origin).toBe(origin);
	expect(readSettingsFile()).toEqual({ storage: { root_path: fresh } });
	expect(listFiles(fresh)).toEqual(
		expect.arrayContaining([".git", path.join("logs", "tz-ps-conductor.log")]),
	);
	expect(listFiles(old)).toEqual(before);
	await recordOpenedPaths(app);
	await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.getMenuItemById("open-logs")?.click(),
	);
	await expect.poll(() => openedPaths(app)).toEqual([path.join(fresh, "logs")]);
	await app.close();
});

test("a folder that cannot be written to, or that nests with the current one, is refused on its control", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const locked = path.join(scratch, "locked");
	mkdirSync(old);
	mkdirSync(locked);
	chmodSync(locked, 0o500);
	const { app } = await launchOnFakeBackend(
		{ storage: { root_path: old } },
		{ [ROOT_VARIABLE]: undefined },
	);
	const settings = await openSettings(app);
	const folder = settings.getByLabel("Data folder", { exact: true });
	const change = settings.getByRole("button", { name: "Change…" });
	const save = settings.getByRole("button", { name: "Save and apply" });

	// Act
	await chooseFolder(app, locked);
	await change.click();

	// Assert
	await expect(folder).toHaveValue(locked);
	await expect(folder).toHaveAttribute("aria-invalid", "true");
	await expect(folder).toHaveAccessibleDescription(
		"This folder cannot be written to",
	);
	await expect(save).toBeDisabled();
	await chooseFolder(app, path.join(old, "inner"));
	await change.click();
	await expect(folder).toHaveAccessibleDescription(
		"This folder is inside the current one",
	);
	await expect(save).toBeDisabled();
	await app.close();
});

test("TZ_PS_CONDUCTOR_DESKTOP_ROOT disables the folder control, and names the variable", async () => {
	// Arrange
	const { app, root } = await launchOnFakeBackend({});

	// Act
	const settings = await openSettings(app);

	// Assert
	await expect(settings.getByLabel("Data folder", { exact: true })).toHaveValue(
		root,
	);
	await expect(
		settings.getByLabel("Data folder", { exact: true }),
	).toBeDisabled();
	await expect(
		settings.getByRole("button", { name: "Change…" }),
	).toBeDisabled();
	await expect(
		settings.getByText(
			`The environment variable ${ROOT_VARIABLE} sets this folder, so you cannot change it here.`,
		),
	).toBeVisible();
	await app.close();
});

test("a folder another Conductor holds rolls back, and the window says it is in use", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const held = path.join(scratch, "held");
	mkdirSync(held);
	const { app, page, backendPids } = await launchOnFakeBackend(
		{ storage: { root_path: old } },
		{ [ROOT_VARIABLE]: undefined, FAKE_BACKEND_ROOT_IN_USE: held },
	);
	const settings = await openSettings(app);
	await chooseFolder(app, held);
	await settings.getByRole("button", { name: "Change…" }).click();

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect(settings.getByRole("alert")).toContainText(
		"Another Conductor is using that folder, so Conductor went back to the previous settings.",
	);
	expect(readSettingsFile()).toEqual({ storage: { root_path: old } });
	await expect.poll(() => backendPids().length).toBe(2);
	await expect(page.getByText("fake backend")).toBeVisible();
	await app.close();
});

test("version history On shows the git path, and turning it Off removes the warehouse settings", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		storage: {
			warehouse_kind: "GIT",
			warehouse_settings: { git_path: "/opt/git/bin/git" },
		},
	});
	const settings = await openSettings(app);
	const history = settings.getByRole("checkbox", { name: "Version history" });
	await expect(history).toBeChecked();
	await expect(settings.getByLabel("Git program", { exact: true })).toHaveValue(
		"/opt/git/bin/git",
	);

	// Act
	await history.uncheck();
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => app.windows().length).toBe(1);
	expect(readSettingsFile()).toEqual({
		storage: { warehouse_kind: "NON_VERSIONED" },
	});
	await app.close();
});

test("a folder other than the default says where the settings are kept, and Show in Finder shows the new folder and the old one", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const fresh = path.join(scratch, "new");
	mkdirSync(old);
	mkdirSync(fresh);
	const { app } = await launchOnFakeBackend(
		{ storage: { root_path: old } },
		{ [ROOT_VARIABLE]: undefined },
	);
	await recordOpenedPaths(app);
	const settings = await openSettings(app);
	await expect(
		settings.getByText(
			`Your settings stay in ${settingsFile()}. Do not delete that folder.`,
		),
	).toBeVisible();
	await chooseFolder(app, fresh);
	await settings.getByRole("button", { name: "Change…" }).click();

	// Act
	await settings
		.getByRole("button", { name: `Show in ${FILE_MANAGER}`, exact: true })
		.click();
	await settings
		.getByRole("button", { name: `Show the old folder in ${FILE_MANAGER}` })
		.click();

	// Assert
	await expect.poll(() => openedPaths(app)).toEqual([fresh, old]);
	await app.close();
});

test("Let AI agents connect writes mcp.enabled, and turning it off writes it false", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "AI Agents");
	const clients = settings.getByRole("checkbox", {
		name: "Let AI agents connect",
	});

	// Act
	await clients.check();
	await saveSettings(app, settings);

	// Assert
	expect(readSettingsFile()).toEqual({ mcp: { enabled: true } });

	// Act
	const again = await openSettings(app, "AI Agents");
	await again
		.getByRole("checkbox", { name: "Let AI agents connect" })
		.uncheck();
	await saveSettings(app, again);

	// Assert
	expect(readSettingsFile()).toEqual({ mcp: { enabled: false } });
	await app.close();
});

test("Let AI agents delete networks shows only while agents may connect, and writes mcp.allow_deletes", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "AI Agents");
	const deletes = settings.getByRole("checkbox", {
		name: "Let AI agents delete networks",
	});

	// Assert
	await expect(deletes).toBeHidden();

	// Act
	await settings
		.getByRole("checkbox", { name: "Let AI agents connect" })
		.check();

	// Assert
	await expect(deletes).toHaveAccessibleDescription(
		"An agent can then delete a network with every version of it. Nothing brings a deleted network back.",
	);

	// Act
	await deletes.check();
	await saveSettings(app, settings);

	// Assert
	expect(readSettingsFile()).toEqual({
		mcp: { enabled: true, allow_deletes: true },
	});
	await app.close();
});

test("a file whose Let AI agents delete networks is not a boolean shows the box unticked, and Save and apply writes it", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		mcp: { enabled: true, allow_deletes: null },
	});
	const settings = await openSettings(app, "AI Agents");
	const deletes = settings.getByRole("checkbox", {
		name: "Let AI agents delete networks",
	});
	await expect(deletes).not.toBeChecked();
	await expect(deletes).toHaveAccessibleDescription(
		"An agent can then delete a network with every version of it. Nothing brings a deleted network back.",
	);

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(readSettingsFile).toEqual({ mcp: { enabled: true } });
	await app.close();
});

test("a file whose Let AI agents connect is not a boolean shows the box unticked, and Save and apply writes it", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({ mcp: { enabled: "yes" } });
	const settings = await openSettings(app, "AI Agents");
	await expect(
		settings.getByRole("checkbox", { name: "Let AI agents connect" }),
	).not.toBeChecked();

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(readSettingsFile).toEqual({ mcp: { enabled: false } });
	await app.close();
});

test("AI Agents shows the running backend's MCP address in one setup prompt, and copies it", async () => {
	// Arrange
	const { app, page } = await launchOnFakeBackend({ mcp: { enabled: true } });
	const url = `${new URL(page.url()).origin}/api/mcp`;
	const prompt = `Add an MCP server named \`conductor\` that uses the Streamable HTTP transport at ${url}, then list my Conductor projects.`;

	// Act
	const settings = await openSettings(app, "AI Agents");

	// Assert
	await expect(settings.locator("#mcp-url")).toHaveText(url);
	await expect(settings.locator("#mcp-prompt")).toHaveText(prompt);
	for (const host of ["Claude", "Cursor", "Codex"]) {
		await expect(settings.locator("#panel-ai")).not.toContainText(host);
	}
	await expect(
		settings.getByText("Save and apply to let agents connect."),
	).toBeHidden();

	// Act
	await settings.getByRole("button", { name: "Copy" }).click();

	// Assert
	await expect(settings.getByRole("button", { name: "Copied" })).toBeVisible();
	expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
		prompt,
	);
	await app.close();
});

test("AI Agents says when the prompt cannot be copied, and keeps Copy to try again", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({ mcp: { enabled: true } });
	const settings = await openSettings(app, "AI Agents");
	await settings.evaluate(() => {
		navigator.clipboard.writeText = () =>
			Promise.reject(new DOMException("Denied", "NotAllowedError"));
	});

	// Act
	await settings.getByRole("button", { name: "Copy" }).click();

	// Assert
	await expect(settings.getByRole("alert")).toHaveText(
		"The prompt could not be copied. Select it and copy it yourself, or try again.",
	);
	await expect(settings.getByRole("button", { name: "Copy" })).toBeVisible();
	await app.close();
});

test("AI Agents says the address waits for a deferred restart, and drops the hint once MCP is served", async () => {
	// Arrange
	const { app, backendPids } = await launchOnFakeBackend(
		{},
		{ FAKE_BACKEND_RUNS: "running" },
	);
	const settings = await openSettings(app, "AI Agents");
	await settings
		.getByRole("checkbox", { name: "Let AI agents connect" })
		.check();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Apply when they finish" })
		.click();
	await expect(settings.locator("#pending")).toBeVisible({ timeout: 5_000 });
	await settings.close();

	// Act
	const waiting = await openSettings(app, "AI Agents");

	// Assert
	await expect(
		waiting.getByText("Agents can connect once the saved settings apply."),
	).toBeVisible();

	// Act
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");
	await expect.poll(() => backendPids().length).toBe(2);
	await waiting.close();
	const applied = await openSettings(app, "AI Agents");

	// Assert
	await expect(applied.locator("#mcp-url")).toBeVisible();
	await expect(applied.locator("#mcp-unsaved")).toBeHidden();
	await app.close();
});

test("AI Agents says a deletes change waits for a deferred restart, and drops the hint once it applies", async () => {
	// Arrange
	const { app, backendPids } = await launchOnFakeBackend(
		{ mcp: { enabled: true } },
		{ FAKE_BACKEND_RUNS: "running" },
	);
	const settings = await openSettings(app, "AI Agents");
	await settings
		.getByRole("checkbox", { name: "Let AI agents delete networks" })
		.check();
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await settings
		.getByRole("alertdialog")
		.getByRole("button", { name: "Apply when they finish" })
		.click();
	await expect(settings.locator("#pending")).toBeVisible({ timeout: 5_000 });
	await settings.close();

	// Act
	const waiting = await openSettings(app, "AI Agents");

	// Assert
	await expect(
		waiting.getByText(
			"Agents can delete networks once the saved settings apply.",
		),
	).toBeVisible();

	// Act
	writeFileSync(path.join(scratch, "fake-backend-state", "runs"), "succeeded");
	await expect.poll(() => backendPids().length).toBe(2);
	await waiting.close();
	const applied = await openSettings(app, "AI Agents");

	// Assert
	await expect(applied.locator("#mcp-url")).toBeVisible();
	await expect(applied.locator("#mcp-deletes-unapplied")).toBeHidden();
	await app.close();
});

/** Saves, and waits for the settings window to close on success. */
async function saveSettings(app: ElectronApplication, settings: Page) {
	await settings.getByRole("button", { name: "Save and apply" }).click();
	await expect.poll(() => app.windows().length).toBe(1);
}

test("Write a log file Off writes a null file and takes Log detail away, and On removes the null", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "Diagnostics");
	const logFile = settings.getByRole("checkbox", { name: "Write a log file" });
	await expect(logFile).toBeChecked();
	await expect(settings.getByLabel("Log file detail")).toHaveValue("INFO");

	// Act
	await logFile.uncheck();
	await expect(settings.getByLabel("Log file detail")).toBeDisabled();
	await saveSettings(app, settings);
	const off = readSettingsFile();
	const reopened = await openSettings(app, "Diagnostics");
	await expect(
		reopened.getByRole("checkbox", { name: "Write a log file" }),
	).not.toBeChecked();
	await reopened.getByRole("checkbox", { name: "Write a log file" }).check();
	await saveSettings(app, reopened);

	// Assert
	expect(off).toEqual({ logging: { file: null } });
	expect(readSettingsFile()).toEqual({});
	await app.close();
});

test("Log detail sets the level beside a hand-set log file, and Off then On again changes nothing", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({
		logging: { file: { path: "/var/log/conductor.log" } },
	});
	const settings = await openSettings(app, "Diagnostics");
	const logFile = settings.getByRole("checkbox", { name: "Write a log file" });
	const save = settings.getByRole("button", { name: "Save and apply" });

	// Act
	await logFile.uncheck();
	await logFile.check();
	await expect(save).toBeDisabled();
	await settings.getByLabel("Log file detail").selectOption("Debug");
	await saveSettings(app, settings);

	// Assert
	expect(readSettingsFile()).toEqual({
		logging: { file: { path: "/var/log/conductor.log", level: "DEBUG" } },
	});
	await app.close();
});

test("Share usage data is on until turned off, which saves at once and restarts nothing", async () => {
	// Arrange
	// No token, as a local, pull request or nightly build has none: a release build carries
	// one, and the test below covers that.
	const { app, userData, backendPids } = await launchOnFakeBackend(
		{},
		{ [NO_USERPILOT_VARIABLE]: "1" },
	);
	const pids = backendPids();
	const settings = await openSettings(app, "Diagnostics");
	const tips = settings.getByRole("checkbox", {
		name: "Share usage data with TransitionZero and our analytics provider",
	});
	await expect(tips).toBeChecked();

	// Act
	await tips.uncheck();
	await saveSettings(app, settings);

	// Assert
	expect(
		JSON.parse(readFileSync(path.join(userData, "preferences.json"), "utf8")),
	).toMatchObject({ productTips: false });
	expect(readSettingsFile()).toEqual({});
	expect(backendPids()).toEqual(pids);
	await app.close();
});

test("Share usage data off restarts the backend where it can send usage events itself", async () => {
	// Arrange
	const { app, userData, backendPids } = await launchOnFakeBackend(
		{},
		{ [USAGE_APP_TOKEN_VARIABLE]: "NX-test-token" },
	);
	const pids = backendPids();
	const settings = await openSettings(app, "Diagnostics");
	const tips = settings.getByRole("checkbox", {
		name: "Share usage data with TransitionZero and our analytics provider",
	});
	await expect(tips).toBeChecked();

	// Act
	await tips.uncheck();
	await saveSettings(app, settings);

	// Assert
	await expect.poll(() => backendPids()).not.toEqual(pids);
	expect(
		JSON.parse(readFileSync(path.join(userData, "preferences.json"), "utf8")),
	).toMatchObject({ productTips: false });
	// The restart applies the choice, and writes no key into the user's own document.
	expect(readSettingsFile()).toEqual({});
	await app.close();
});

test("a build told to carry no Userpilot token gives the page none, and no request reaches Userpilot", async () => {
	// Arrange
	const { app, page } = await launchOnFakeBackend(
		{},
		{ [NO_USERPILOT_VARIABLE]: "1" },
	);
	const failed = page.waitForEvent("requestfailed", (request) =>
		request.url().includes("userpilot.io"),
	);

	// Act
	const token = await page.evaluate(() =>
		(
			window as unknown as {
				desktop: { productTips: { token(): Promise<string | undefined> } };
			}
		).desktop.productTips.token(),
	);
	await page.evaluate(() => {
		const script = document.createElement("script");
		script.src = "https://js.userpilot.io/sdk/latest.js";
		document.head.append(script);
	});

	// Assert
	expect(token).toBeUndefined();
	expect((await failed).failure()?.errorText).toBe(
		"net::ERR_BLOCKED_BY_CLIENT",
	);
	await app.close();
});

test("telemetry stays off until an endpoint is set under Advanced, and says so beside its control", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "Diagnostics");
	const usage = settings.getByRole("checkbox", { name: "Send telemetry" });
	await expect(usage).toBeDisabled();
	await expect(usage).toHaveAccessibleDescription(
		"Set an endpoint under Advanced first",
	);

	// Act
	await settings.getByRole("tab", { name: "Advanced" }).click();
	await settings
		.getByLabel("Telemetry endpoint")
		.fill("https://otel.example.org");
	await settings.getByRole("tab", { name: "Diagnostics" }).click();
	await usage.check();
	await saveSettings(app, settings);

	// Assert
	expect(readSettingsFile()).toEqual({
		telemetry: { enabled: true, endpoint: "https://otel.example.org" },
	});
	await app.close();
});

test("an endpoint with credentials, a query string or a fragment is refused on its control", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "Advanced");
	const endpoint = settings.getByLabel("Telemetry endpoint");
	const save = settings.getByRole("button", { name: "Save and apply" });
	const refused = [
		[
			"https://user:pass@otel.example.org", // trufflehog:ignore
			"Put credentials in OTEL_EXPORTER_OTLP_HEADERS, not the URL",
		],
		[
			"https://otel.example.org/?token=x",
			"Leave out the query string and fragment",
		],
		[
			"https://otel.example.org/#part",
			"Leave out the query string and fragment",
		],
	];

	for (const [typed, message] of refused) {
		// Act
		await endpoint.fill(typed as string);

		// Assert
		await expect(endpoint).toHaveAttribute("aria-invalid", "true");
		await expect(endpoint).toHaveAccessibleDescription(message as string);
		await expect(save).toBeDisabled();
	}
	await settings.getByRole("tab", { name: "Diagnostics" }).click();
	await expect(
		settings.getByRole("checkbox", { name: "Send telemetry" }),
	).toBeDisabled();
	await app.close();
});

test("tries and waits are checked on their controls, and saved when they differ from the default", async () => {
	// Arrange
	const { app } = await launchOnFakeBackend({});
	const settings = await openSettings(app, "Advanced");
	const attempts = settings.getByLabel("Tries");
	const backoff = settings.getByLabel("First wait (seconds)");
	const rate = settings.getByLabel("Multiply each wait by");
	await expect(attempts).toHaveValue("3");
	await expect(backoff).toHaveValue("2");
	await expect(rate).toHaveValue("2");

	// Act
	await attempts.fill("0");
	await rate.fill("0.5");

	// Assert
	await expect(attempts).toHaveAccessibleDescription(
		"Use a whole number, at least 1",
	);
	await expect(rate).toHaveAccessibleDescription("Use 1 or more");
	await expect(
		settings.getByRole("button", { name: "Save and apply" }),
	).toBeDisabled();
	await attempts.fill("5");
	await backoff.fill("10");
	await rate.fill("1.5");
	await saveSettings(app, settings);
	expect(readSettingsFile()).toEqual({
		durable: { max_attempts: 5, backoff_seconds: 10, backoff_rate: 1.5 },
	});
	await app.close();
});

test("Log detail reaches the real backend's log file, which follows a folder change, and Open Logs opens its folder", async () => {
	// Arrange
	const old = path.join(scratch, "old");
	const fresh = path.join(scratch, "new");
	mkdirSync(fresh);
	writeFileSync(
		settingsFile(),
		JSON.stringify({ storage: { root_path: old } }),
	);
	const { app, page, backendPids } = await launch({
		[ROOT_VARIABLE]: undefined,
		[CONFIG_VARIABLE]: settingsFile(),
	});
	await expectHomePage(page);
	const settings = await openSettings(app);
	await chooseFolder(app, fresh);
	await settings.getByRole("button", { name: "Change…" }).click();
	await settings.getByRole("tab", { name: "Diagnostics" }).click();
	await settings.getByLabel("Log file detail").selectOption("Debug");

	// Act
	await settings.getByRole("button", { name: "Save and apply" }).click();

	// Assert
	await expect.poll(() => backendPids().length).toBe(2);
	await expectHomePage(page);
	expect(readSettingsFile()).toEqual({
		storage: { root_path: fresh },
		logging: { file: { level: "DEBUG" } },
	});
	const log = path.join(fresh, "logs", "tz-ps-conductor.log");
	await expect
		.poll(() => (existsSync(log) ? readFileSync(log, "utf8") : ""))
		.toMatch(/ DEBUG /);
	await recordOpenedPaths(app);
	const reopened = await openSettings(app, "Diagnostics");
	await reopened.getByRole("button", { name: "Open Logs" }).click();
	await expect.poll(() => openedPaths(app)).toEqual([path.join(fresh, "logs")]);
	await app.close();
});

test("A relative log file path writes under the storage folder, and Open Logs opens its folder", async () => {
	// Arrange
	const root = path.join(scratch, "root");
	writeFileSync(
		settingsFile(),
		JSON.stringify({
			storage: { root_path: root },
			logging: { file: { path: "diagnostics/conductor.log", level: "DEBUG" } },
		}),
	);

	// Act
	const { app, page } = await launch({
		[ROOT_VARIABLE]: undefined,
		[CONFIG_VARIABLE]: settingsFile(),
	});
	await expectHomePage(page);

	// Assert
	const log = path.join(root, "diagnostics", "conductor.log");
	await expect
		.poll(() => (existsSync(log) ? readFileSync(log, "utf8") : ""))
		.toMatch(/ DEBUG /);
	await recordOpenedPaths(app);
	const settings = await openSettings(app, "Diagnostics");
	await settings.getByRole("button", { name: "Open Logs" }).click();
	await expect
		.poll(() => openedPaths(app))
		.toEqual([path.join(root, "diagnostics")]);
	await app.close();
});
