import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { MessageBoxOptions } from "electron";
import type { InstallProgress, WheelPin } from "../src/gurobi.ts";
import { Preferences } from "../src/preferences.ts";
import { ProductTips } from "../src/product-tips.ts";
import type { GurobiOptions } from "../src/settings-window/controller.ts";
import { SettingsController } from "../src/settings-window/controller.ts";
import type { TrialStart } from "../src/supervisor.ts";
import { Welcome } from "../src/welcome.ts";

const PIN: WheelPin = {
	version: "14.0.0",
	pythonTag: "cp313",
	url: "http://127.0.0.1/gurobipy.whl",
	sizeBytes: 16_661_329,
	sha256: "0".repeat(64),
};
const RESTART = 1;
const CANCEL = 0;

let scratch: string;
let home: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-welcome-"));
	home = path.join(scratch, "home");
	mkdirSync(home, { recursive: true });
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function configFile() {
	return path.join(home, "tz-ps-conductor", "config.json");
}

function readConfig() {
	return JSON.parse(readFileSync(configFile(), "utf8"));
}

function gurobiFolder() {
	const folder = path.join(scratch, "solvers", "gurobipy-14.0.0-cp313");
	mkdirSync(folder, { recursive: true });
	return folder;
}

function licenceFile() {
	const file = path.join(scratch, "gurobi.lic");
	writeFileSync(file, "licence");
	return file;
}

function setUp({
	runs = 0,
	answers = [RESTART],
	folder,
	stop,
	chooseFolder,
	answer,
	token,
	config = {},
	env = {},
	offered = false,
	offersGurobi,
	trial = {
		outcome: "listening",
		backend: { url: "http://127.0.0.1:8123/", pid: 1 },
	},
	install = async () => ({
		outcome: "installed" as const,
		folder: gurobiFolder(),
	}),
}: {
	runs?: number;
	answers?: number[];
	folder?: string;
	config?: unknown;
	env?: Record<string, string>;
	offered?: boolean;
	offersGurobi?: () => Promise<boolean>;
	trial?: TrialStart;
	install?: GurobiOptions["install"];
	stop?: () => Promise<void>;
	chooseFolder?: () => Promise<string | undefined>;
	answer?: () => Promise<number>;
	token?: string;
} = {}) {
	writeFileSync(path.join(home, ".keep"), "");
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), JSON.stringify(config));
	const restarts: string[] = [];
	const controller = new SettingsController({
		env,
		home,
		platform: process.platform,
		machine: { cpus: 8, memoryBytes: 32 * 1024 ** 3 },
		backend: {
			start: () => restarts.push("start"),
			startTrial: async () => {
				restarts.push("start trial");
				return trial;
			},
			stop:
				stop ??
				(async () => {
					restarts.push("stop");
				}),
		},
		countRuns: async () => runs,
		offersGurobi: offersGurobi ?? (async () => offered),
		isGitInstalled: () => true,
		gurobi: {
			pin: PIN,
			python: "/payload/python/bin/python3",
			solversFolder: path.join(scratch, "solvers"),
			install,
			remove: () => {},
		},
		onApplying: () => {},
		onPending: () => {},
		backendOrigin: () => "http://127.0.0.1:8123",
		readServedMcp: async () => ({ isServed: false, allowsDeletes: false }),
		pollMs: 5,
	});
	const preferences = new Preferences(
		path.join(scratch, "preferences.json"),
		"1.2.0",
	);
	const productTips = new ProductTips(token, preferences, () => {});
	const asked: MessageBoxOptions[] = [];
	const pickers: string[] = [];
	const progress: [InstallProgress, string | undefined][] = [];
	const handlers = new Map<
		string,
		(event: unknown, ...args: unknown[]) => unknown
	>();
	new Welcome({
		ipc: {
			handle: (channel, handler) => {
				handlers.set(channel, handler as never);
			},
		},
		isMainWindow: (event) => (event as unknown as { main: boolean }).main,
		controller,
		preferences,
		productTips,
		home,
		ask: async (options) => {
			asked.push(options);
			return answer?.() ?? answers.shift() ?? CANCEL;
		},
		chooseFolder:
			chooseFolder ??
			(async () => {
				pickers.push("folder");
				return folder;
			}),
		chooseLicence: async () => {
			pickers.push("licence");
			return licenceFile();
		},
		sendProgress: (shown, licence) => progress.push([shown, licence]),
	});
	const callFrom = (main: boolean, channel: string, ...args: unknown[]) =>
		Promise.resolve().then(() =>
			handlers.get(`welcome:${channel}`)?.({ main }, ...args),
		);
	const call = (channel: string, ...args: unknown[]) =>
		callFrom(true, channel, ...args);
	return {
		call,
		callFrom,
		handlers,
		asked,
		pickers,
		progress,
		restarts,
		preferences,
		controller,
		productTips,
	};
}

test("refuses every call from a page that is not the main window, and opens nothing", async () => {
	// Arrange
	const { callFrom, handlers, pickers, asked } = setUp({
		folder: path.join(scratch, "elsewhere"),
	});

	// Act
	const refusals = await Promise.all(
		[...handlers.keys()].map((channel) =>
			callFrom(false, channel.replace("welcome:", ""), true).then(
				() => "answered",
				(error: Error) => error.message,
			),
		),
	);

	// Assert
	expect(handlers.size).toBe(7);
	expect(new Set(refusals)).toEqual(
		new Set(["Only Conductor's main window may use the welcome"]),
	);
	expect([pickers, asked]).toEqual([[], []]);
});

test("shows the saved settings, with nothing staged", async () => {
	// Arrange
	const { call } = setUp();

	// Act
	const view = await call("view");

	// Assert
	expect(view).toEqual({
		shown: false,
		folder: path.join("~", "tz-ps-conductor"),
		defaultFolder: path.join("~", "tz-ps-conductor"),
		folderChanged: false,
		gurobi: "available",
		aiClients: false,
		aiClientsSaved: false,
		mcpUrl: "http://127.0.0.1:8123/api/mcp",
		changes: [],
	});
});

test("stages a chosen folder until the default is chosen again, and keeps it when the picker is cancelled", async () => {
	// Arrange
	const chosen = path.join(home, "Documents", "Conductor");
	const { call } = setUp({ folder: chosen });

	// Act
	await call("choose-folder");
	const staged = await call("view");
	await call("choose-folder", true);
	const reset = await call("view");

	// Assert
	expect(staged).toMatchObject({
		folder: path.join("~", "Documents", "Conductor"),
		folderChanged: true,
		changes: [`Data folder: ${path.join("~", "Documents", "Conductor")}`],
	});
	expect(reset).toMatchObject({
		folder: path.join("~", "tz-ps-conductor"),
		folderChanged: false,
		changes: [],
	});
});

test("stages AI agents, ignores what is not a yes or no, and drops a choice set back to the saved one", async () => {
	// Arrange
	const { call } = setUp();

	// Act
	await call("set", { aiClients: true });
	await call("set", { aiClients: "yes" });
	await call("set", "yes");
	const staged = await call("view");
	await call("set", { aiClients: false });
	const back = await call("view");

	// Assert
	expect(staged).toMatchObject({
		aiClients: true,
		aiClientsSaved: false,
		changes: ["AI agents: on"],
	});
	expect(back).toMatchObject({ aiClients: false, changes: [] });
});

test("asks before it applies, listing every change, and applies nothing when cancelled", async () => {
	// Arrange
	const { call, asked, restarts, preferences } = setUp({ answers: [CANCEL] });
	await call("set", { aiClients: true });

	// Act
	const result = await call("apply");

	// Assert
	expect(result).toEqual({ outcome: "cancelled" });
	expect(asked).toMatchObject([
		{
			message: "Restart Conductor to use these settings?",
			detail: "AI agents: on",
			buttons: ["Cancel", "Restart"],
		},
	]);
	expect(readConfig()).toEqual({});
	expect(restarts).toEqual([]);
	expect(preferences.welcomeShown).toBe(false);
	expect(await call("view")).toMatchObject({
		changes: ["AI agents: on"],
	});
});

test("marks the welcome shown, then saves every staged change and restarts the server", async () => {
	// Arrange
	const chosen = path.join(home, "Documents", "Conductor");
	const { call, restarts, preferences } = setUp({ folder: chosen });
	await call("choose-folder");
	await call("set", { aiClients: true });

	// Act
	const result = await call("apply");

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect(preferences.welcomeShown).toBe(true);
	expect(readConfig()).toMatchObject({
		storage: { root_path: chosen },
		mcp: { enabled: true },
	});
	expect(restarts).toContain("start trial");
	expect(await call("view")).toEqual({ shown: true });
});

test("offers usage data on with a token, and turning it off restarts the backend", async () => {
	// Arrange
	// What a launch reads, taken while the backend is down, as the restart's launch does.
	let choiceAtLaunch: boolean | undefined;
	const tips: { instance?: ProductTips } = {};
	const { call, asked, restarts, preferences, productTips } = setUp({
		token: "NX-test",
		stop: async () => {
			choiceAtLaunch = tips.instance?.takeChoiceForLaunch();
		},
	});
	tips.instance = productTips;
	const before = await call("view");
	await call("set", { usageData: false });

	// Act
	const staged = await call("view");
	const result = await call("apply");

	// Assert
	expect(before).toMatchObject({ usageData: true });
	expect(staged).toMatchObject({
		usageData: false,
		changes: ["Usage data: off"],
	});
	expect(result).toEqual({ outcome: "applied" });
	expect(asked[0]).toMatchObject({ detail: "Usage data: off" });
	expect(restarts).toContain("start trial");
	expect(choiceAtLaunch).toBe(false);
	expect([preferences.productTips, preferences.welcomeShown]).toEqual([
		false,
		true,
	]);
});

test("leaves the saved choice for the backend a refused apply starts again", async () => {
	// Arrange
	const { call, preferences, productTips } = setUp({
		token: "NX-test",
		trial: { outcome: "refused", error: new Error("the backend refused it") },
	});
	await call("set", { usageData: false });

	// Act
	const result = await call("apply");

	// Assert
	expect(result).toMatchObject({ outcome: "rolled back" });
	// The rollback's own launch reads this, and must not read the refused choice.
	expect(productTips.takeChoiceForLaunch()).toBe(true);
	expect(preferences.productTips).toBe(true);
	expect(await call("view")).toMatchObject({ usageData: false });
});

test("needs no restart for usage data in a build that carries no token", async () => {
	// Arrange
	const { call, asked, restarts, preferences } = setUp();

	// Act
	await call("set", { usageData: false });
	const result = await call("apply");

	// Assert
	expect(result).toEqual({ outcome: "applied" });
	expect([asked, restarts]).toEqual([[], []]);
	expect(preferences.productTips).toBe(false);
	expect(preferences.welcomeShown).toBe(true);
});

test("keeps the welcome open with its usage data choice when preferences cannot be written", async () => {
	// Arrange
	const { call, preferences } = setUp({ token: "NX-test" });
	preferences.productTips = true;
	chmodSync(path.join(scratch, "preferences.json"), 0o444);
	await call("set", { usageData: false });

	// Act
	const failed = await call("apply").then(
		() => false,
		() => true,
	);

	// Assert
	expect(failed).toBe(true);
	expect(preferences.productTips).toBe(true);
	expect(await call("view")).toMatchObject({ usageData: false });
});

test("asks again while solves run, and with Apply when they finish writes the file without restarting", async () => {
	// Arrange
	const { call, asked, restarts } = setUp({ runs: 2, answers: [RESTART, 1] });
	await call("set", { aiClients: true });

	// Act
	const result = await call("apply");

	// Assert
	expect(asked[1]).toMatchObject({
		message: "2 solves are running",
		buttons: ["Cancel", "Apply when they finish", "Restart now"],
	});
	expect(result).toMatchObject({ outcome: "waiting" });
	expect(readConfig()).toMatchObject({ mcp: { enabled: true } });
	expect(restarts).toEqual([]);
});

test("leaves a config file that cannot be written with Apply when they finish to the page, not a message box", async () => {
	test.skip(
		process.platform === "win32",
		"Windows ignores the POSIX mode bits that make the folder read-only",
	);
	// Arrange
	const { call, asked, preferences } = setUp({
		runs: 1,
		answers: [RESTART, 1],
	});
	await call("set", { aiClients: true });
	chmodSync(path.dirname(configFile()), 0o500);

	// Act
	const result = await call("apply").finally(() =>
		chmodSync(path.dirname(configFile()), 0o700),
	);

	// Assert
	expect(result).toMatchObject({ outcome: "not written" });
	expect(asked).toHaveLength(2);
	expect(preferences.welcomeShown).toBe(false);
});

test("applies nothing when the user cancels the question about running solves", async () => {
	// Arrange
	const { call, restarts, preferences } = setUp({
		runs: 1,
		answers: [RESTART, CANCEL],
	});
	await call("set", { aiClients: true });

	// Act
	const result = await call("apply");

	// Assert
	expect(result).toEqual({ outcome: "cancelled" });
	expect(readConfig()).toEqual({});
	expect(restarts).toEqual([]);
	expect(preferences.welcomeShown).toBe(false);
});

test("says natively when the server refuses the new settings, and leaves the welcome to show again", async () => {
	// Arrange
	const { call, asked, preferences } = setUp({
		answers: [RESTART],
		trial: { outcome: "refused", error: new Error("bad settings") },
	});
	await call("set", { aiClients: true });

	// Act
	const result = await call("apply");

	// Assert
	expect(result).toMatchObject({ outcome: "rolled back" });
	expect(asked[1]).toMatchObject({
		type: "warning",
		message: "Conductor could not apply the settings",
	});
	expect(preferences.welcomeShown).toBe(false);
	expect(await call("view")).toMatchObject({ changes: ["AI agents: on"] });
});

test("answers only view once the welcome has been shown", async () => {
	// Arrange
	const { call, preferences, asked } = setUp();
	preferences.welcomeShown = true;

	// Act
	const refusals = await Promise.all(
		["set", "apply", "add-gurobi", "dismiss"].map((channel) =>
			call(channel, true).then(
				() => "answered",
				(error: Error) => error.message,
			),
		),
	);

	// Assert
	expect(new Set(refusals)).toEqual(new Set(["The welcome has been shown"]));
	expect(asked).toEqual([]);
	expect(await call("view")).toEqual({ shown: true });
});

test("saves nothing when the welcome is dismissed while its Restart question is open, and runs one apply at a time", async () => {
	// Arrange
	let restart: ((answer: number) => void) | undefined;
	const { call, restarts } = setUp({
		answer: () => new Promise((resolve) => (restart = resolve)),
	});
	await call("set", { aiClients: true });
	const applying = call("apply");
	await expect.poll(() => restart).toBeDefined();

	// Act
	const second = await call("apply");
	await call("dismiss");
	restart?.(RESTART);

	// Assert
	expect(second).toEqual({ outcome: "cancelled" });
	expect(await applying).toEqual({ outcome: "cancelled" });
	expect(readConfig()).toEqual({});
	expect(restarts).toEqual([]);
});

test("adds Gurobi through the terms and the licence picker, stages it, and shows progress with the licence", async () => {
	// Arrange
	const { call, pickers, progress } = setUp({ answers: [1, RESTART] });

	// Act
	const added = await call("add-gurobi");
	const view = await call("view");
	await call("apply");

	// Assert
	expect(added).toEqual({ outcome: "installed" });
	expect(pickers).toEqual(["licence"]);
	expect(progress).toEqual([
		[{ receivedBytes: 0, totalBytes: PIN.sizeBytes }, "gurobi.lic"],
	]);
	expect(view).toMatchObject({ gurobi: "ready", changes: ["Gurobi: added"] });
	expect(readConfig()).toMatchObject({
		gurobi: { package_path: gurobiFolder(), licence_file: licenceFile() },
	});
});

test("adds no Gurobi when the terms are declined", async () => {
	// Arrange
	const { call, pickers } = setUp({ answers: [0] });

	// Act
	const added = await call("add-gurobi");

	// Assert
	expect(added).toEqual({ outcome: "cancelled" });
	expect(pickers).toEqual([]);
	expect(await call("view")).toMatchObject({ gurobi: "available" });
});

test("refuses before any prompt while the Settings window installs Gurobi, and its Cancel leaves that install alone", async () => {
	// Arrange
	let finish: () => void = () => {};
	let signal: AbortSignal | undefined;
	const { call, controller, asked } = setUp({
		answers: [1],
		install: (options) => {
			signal = options.signal;
			return new Promise((resolve) => {
				finish = () =>
					resolve({ outcome: "installed", folder: gurobiFolder() });
			});
		},
	});
	const running = controller.addGurobi(
		{
			ask: async () => 1,
			chooseLicence: async () => licenceFile(),
			onProgress: () => {},
		},
		new AbortController().signal,
	);
	await expect.poll(() => signal).toBeDefined();

	// Act
	const added = await call("add-gurobi");
	await call("cancel-gurobi");

	// Assert
	expect(added).toEqual({
		outcome: "refused",
		message: "Gurobi is already being installed",
	});
	expect(asked).toEqual([]);
	expect(signal?.aborted).toBe(false);
	finish();
	await running;
});

test("refuses a second add while the first one's licence picker is open", async () => {
	// Arrange
	let pick: (file: string) => void = () => {};
	const { call, controller } = setUp({ answers: [1] });
	const first = controller.addGurobi(
		{
			ask: async () => 1,
			chooseLicence: () => new Promise((resolve) => (pick = resolve)),
			onProgress: () => {},
		},
		new AbortController().signal,
	);

	// Act
	const second = await call("add-gurobi");
	pick(licenceFile());

	// Assert
	expect(second).toEqual({
		outcome: "refused",
		message: "Gurobi is already being installed",
	});
	expect(await first).toMatchObject({ outcome: "installed" });
});

test("Cancel stops the download the welcome started", async () => {
	// Arrange
	let signal: AbortSignal | undefined;
	const { call } = setUp({
		answers: [1],
		install: (options) => {
			signal = options.signal;
			return new Promise((resolve) => {
				options.signal?.addEventListener("abort", () =>
					resolve({ outcome: "cancelled" }),
				);
			});
		},
	});
	const adding = call("add-gurobi");
	await expect.poll(() => signal).toBeDefined();

	// Act
	await call("cancel-gurobi");

	// Assert
	expect(await adding).toEqual({ outcome: "cancelled" });
	expect(await call("view")).toMatchObject({ gurobi: "available" });
});

test("stages no folder when an environment variable sets it", async () => {
	// Arrange
	const fixed = path.join(scratch, "fixed");
	const { call, pickers } = setUp({
		env: { TZ_PS_CONDUCTOR_DESKTOP_ROOT: fixed },
		folder: path.join(home, "Elsewhere"),
	});

	// Act
	await call("choose-folder");
	await call("choose-folder", true);
	const view = await call("view");

	// Assert
	expect(view).toMatchObject({
		folderFixedBy: "TZ_PS_CONDUCTOR_DESKTOP_ROOT",
		folderChanged: false,
		changes: [],
	});
	expect(pickers).toEqual([]);
});

test("Use the default stages the default folder over a custom one already saved", async () => {
	// Arrange
	const custom = path.join(home, "Work");
	const { call } = setUp({ config: { storage: { root_path: custom } } });

	// Act
	const before = await call("view");
	await call("choose-folder", true);
	const after = await call("view");

	// Assert
	expect(before).toMatchObject({
		folder: path.join("~", "Work"),
		folderChanged: false,
		changes: [],
	});
	expect(after).toMatchObject({
		folder: path.join("~", "tz-ps-conductor"),
		changes: [`Data folder: ${path.join("~", "tz-ps-conductor")}`],
	});
});

test("shows Gurobi as ready only when the server offers it", async () => {
	// Arrange
	const offered = setUp({ offered: true });

	// Act
	const view = await offered.call("view");

	// Assert
	expect(view).toMatchObject({ gurobi: "ready" });
});

test("shows a Gurobi set up by hand as ready, even when the server does not offer it", async () => {
	// Arrange
	const { call } = setUp({
		config: { gurobi: { package_path: path.join(scratch, "own-gurobi") } },
	});

	// Act
	const view = await call("view");

	// Assert
	expect(view).toMatchObject({ gurobi: "ready" });
});

test("lets the welcome show again when the save throws", async () => {
	// Arrange
	const { call, preferences } = setUp({
		stop: async () => {
			throw new Error("the backend would not stop");
		},
	});
	await call("set", { aiClients: true });

	// Act
	const failed = await call("apply").then(
		() => undefined,
		(error: Error) => error.message,
	);

	// Assert
	expect(failed).toBe("the backend would not stop");
	expect(preferences.welcomeShown).toBe(false);
});

test("stages nothing from a picker that closes after the welcome was dismissed", async () => {
	// Arrange
	let pick: ((folder: string) => void) | undefined;
	const { call, preferences } = setUp({
		chooseFolder: () => new Promise((resolve) => (pick = resolve)),
	});
	const choosing = call("choose-folder");
	await expect.poll(() => pick).toBeDefined();

	// Act
	await call("dismiss");
	pick?.(path.join(home, "Elsewhere"));

	// Assert
	expect(await choosing).toBeUndefined();
	preferences.welcomeShown = false;
	expect(await call("view")).toMatchObject({ changes: [] });
});

test("answers a view or opens a picker only if the welcome was not dismissed while it read the settings", async () => {
	// Arrange
	const reads: (() => void)[] = [];
	const { call, pickers } = setUp({
		offersGurobi: () =>
			new Promise((resolve) => reads.push(() => resolve(false))),
	});
	const viewing = call("view");
	const choosing = call("choose-folder");
	await expect.poll(() => reads.length).toBe(2);

	// Act
	await call("dismiss");
	for (const read of reads) {
		read();
	}

	// Assert
	expect(await viewing).toEqual({ shown: true });
	await choosing;
	expect(pickers).toEqual([]);
});

test("stages no Gurobi whose install finishes after Cancel", async () => {
	// Arrange
	let signal: AbortSignal | undefined;
	const { call } = setUp({
		answers: [1],
		install: (options) => {
			signal = options.signal;
			return new Promise((resolve) => {
				options.signal?.addEventListener("abort", () =>
					resolve({ outcome: "installed", folder: gurobiFolder() }),
				);
			});
		},
	});
	const adding = call("add-gurobi");
	await expect.poll(() => signal).toBeDefined();

	// Act
	await call("cancel-gurobi");

	// Assert
	expect(await adding).toEqual({ outcome: "cancelled" });
	expect(await call("view")).toMatchObject({
		gurobi: "available",
		changes: [],
	});
});

test("keeps the welcome usable when its preference cannot be written at apply", async () => {
	// Arrange
	mkdirSync(path.join(scratch, "preferences.json"));
	const { call, preferences } = setUp();
	await call("set", { aiClients: true });

	// Act
	const failed = await call("apply").then(
		() => false,
		() => true,
	);
	const after = await call("set", { aiClients: false }).then(
		() => "answered",
		(error: Error) => error.message,
	);

	// Assert
	expect(failed).toBe(true);
	expect(preferences.welcomeShown).toBe(false);
	expect(after).toBe("answered");
});

test("dismissing marks the welcome shown and drops what was staged", async () => {
	// Arrange
	const { call, preferences } = setUp({ token: "NX-test" });
	await call("set", { aiClients: true, usageData: false });

	// Act
	await call("dismiss");

	// Assert
	expect(preferences.welcomeShown).toBe(true);
	expect(preferences.productTips).toBe(true);
	expect(await call("view")).toEqual({ shown: true });
	preferences.welcomeShown = false;
	expect(await call("view")).toMatchObject({ usageData: true, changes: [] });
	expect(existsSync(configFile())).toBe(true);
	expect(readConfig()).toEqual({});
});
