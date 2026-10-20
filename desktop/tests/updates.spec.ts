import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import electronUpdater from "electron-updater";
import {
	type CheckResult,
	type FeedOptions,
	isRunInProgress,
	OWNER,
	REPO,
	readGhToken,
	UpdateController,
	type UpdateOptions,
	type Updater,
	type UpdateState,
} from "../src/updates.ts";

const TOKEN = "gho_fakeTokenForTheTests";

class FakeUpdater extends EventEmitter implements Updater {
	channel: string | null = null;
	allowPrerelease = false;
	allowDowngrade = false;
	autoDownload = true;
	autoInstallOnAppQuit = true;
	readonly feeds: FeedOptions[] = [];
	readonly installs: [boolean | undefined, boolean | undefined][] = [];
	checks = 0;
	readonly #onCheck: (updater: FakeUpdater) => CheckResult | undefined;

	constructor(onCheck: (updater: FakeUpdater) => CheckResult | undefined) {
		super();
		this.#onCheck = onCheck;
	}

	setFeedURL(options: FeedOptions): void {
		this.feeds.push(options);
	}

	async checkForUpdates(): Promise<CheckResult> {
		this.checks += 1;
		this.emit("checking-for-update");
		return this.#onCheck(this) ?? {};
	}

	quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
		this.installs.push([isSilent, isForceRunAfter]);
	}
}

function notFound(updater: FakeUpdater): undefined {
	const error = Object.assign(
		new Error("Cannot find latest.yml in the latest release artifacts: 404"),
		{ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" },
	);
	updater.emit("error", error);
}

function upToDate(updater: FakeUpdater): undefined {
	updater.emit("update-not-available", { version: "1.2.0" });
}

let scratch: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-updates-"));
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function controller(options: Partial<UpdateOptions> = {}) {
	const states: UpdateState[] = [];
	const logged: string[] = [];
	const updates = new UpdateController({
		platform: "win32",
		currentVersion: "1.2.0",
		channel: "stable",
		updater: undefined,
		github: undefined,
		readToken: () => TOKEN,
		runInProgress: async () => false,
		onState: (state) => states.push(state),
		log: (message) => logged.push(message),
		...options,
	});
	return { updates, states, logged };
}

test("checks the private feed with the token gh gives, on the stable channel", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	const { updates, states, logged } = controller({ updater });

	// Act
	await updates.check();

	// Assert
	expect(updater.feeds).toEqual([
		{ provider: "github", owner: OWNER, repo: REPO, token: TOKEN },
	]);
	expect({
		channel: updater.channel,
		allowPrerelease: updater.allowPrerelease,
		allowDowngrade: updater.allowDowngrade,
		autoInstallOnAppQuit: updater.autoInstallOnAppQuit,
	}).toEqual({
		channel: "latest",
		allowPrerelease: false,
		allowDowngrade: false,
		autoInstallOnAppQuit: false,
	});
	expect(states.map((state) => state.status)).toEqual(["checking", "idle"]);
	expect(logged.join("\n")).not.toContain(TOKEN);
});

test("asks the public feed with no token, and says updates are unavailable when it refuses", async () => {
	// Arrange
	const updater = new FakeUpdater(notFound);
	const { updates, logged } = controller({
		updater,
		readToken: () => undefined,
	});

	// Act
	await updates.check();
	await updates.check();

	// Assert
	expect(updater.feeds[0]).toEqual({
		provider: "github",
		owner: OWNER,
		repo: REPO,
	});
	expect(updates.state).toMatchObject({
		status: "unavailable",
		releasesUrl: `https://github.com/${OWNER}/${REPO}/releases`,
	});
	expect(logged).toHaveLength(1);
});

/** electron-updater's own Windows updater, as a packaged app on 1.2.0 has it, sending
 * its requests with Node's http in place of Electron's net. */
function realUpdater(): Updater {
	const updater = new electronUpdater.NsisUpdater(null, {
		version: "1.2.0",
		name: "Composer",
		isPackaged: true,
		appUpdateConfigPath: path.join(scratch, "app-update.yml"),
		userDataPath: scratch,
		baseCachePath: scratch,
		whenReady: async () => {},
		relaunch: () => {},
		quit: () => {},
		onQuit: () => {},
	});
	updater.logger = null;
	// builder-util-runtime is electron-updater's dependency, not ours.
	const { HttpExecutor } = createRequire(
		createRequire(import.meta.url).resolve("electron-updater"),
	)("builder-util-runtime");
	class NodeExecutor extends HttpExecutor {
		createRequest(
			options: Parameters<typeof request>[0],
			callback: Parameters<typeof request>[1],
		) {
			return request(options, callback);
		}
	}
	Object.assign(updater, { httpExecutor: new NodeExecutor() });
	return updater;
}

async function serveStatus(status: number) {
	const server = createServer((_request, response) => {
		response.statusCode = status;
		response.end("{}");
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	return {
		github: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}

test("with a token, reports a check that cannot reach GitHub or is refused as failed, and a 404 as up to date", async () => {
	// Arrange
	const unauthorized = await serveStatus(401);
	const missing = await serveStatus(404);
	const checks = {
		closed: controller({
			updater: realUpdater(),
			github: "http://127.0.0.1:9",
		}),
		unauthorized: controller({
			updater: realUpdater(),
			github: unauthorized.github,
		}),
		missing: controller({ updater: realUpdater(), github: missing.github }),
	};

	// Act
	for (const { updates } of Object.values(checks)) {
		await updates.check();
	}

	// Assert
	expect({
		closed: checks.closed.updates.state.status,
		unauthorized: checks.unauthorized.updates.state.status,
		missing: checks.missing.updates.state.status,
	}).toEqual({ closed: "error", unauthorized: "error", missing: "idle" });
	await unauthorized.close();
	await missing.close();
});

test("takes nightlies on the nightly channel, and allows the downgrade on switching a nightly to stable", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	const { updates } = controller({
		updater,
		currentVersion: "1.2.1-nightly.20261019",
		channel: "nightly",
	});
	await updates.check();
	const nightly = {
		channel: updater.channel,
		allowPrerelease: updater.allowPrerelease,
		allowDowngrade: updater.allowDowngrade,
	};

	// Act
	await updates.setChannel("stable");

	// Assert
	expect(nightly).toEqual({
		channel: "nightly",
		allowPrerelease: true,
		allowDowngrade: false,
	});
	expect({
		channel: updater.channel,
		allowPrerelease: updater.allowPrerelease,
		allowDowngrade: updater.allowDowngrade,
		checks: updater.checks,
		state: updates.state.channel,
	}).toEqual({
		channel: "latest",
		allowPrerelease: false,
		allowDowngrade: true,
		checks: 2,
		state: "stable",
	});
});

test("reports the download, then the update ready to install", async () => {
	// Arrange
	const updater = new FakeUpdater((it) => {
		it.emit("update-available", { version: "1.3.0" });
		it.emit("download-progress", { percent: 40.5 });
		it.emit("update-downloaded", { version: "1.3.0" });
	});
	const { updates, states } = controller({ updater });

	// Act
	await updates.check();

	// Assert
	expect(
		states.map(({ status, version, percent }) => ({
			status,
			version,
			percent,
		})),
	).toEqual([
		{ status: "checking", version: undefined, percent: undefined },
		{ status: "available", version: "1.3.0", percent: undefined },
		{ status: "downloading", version: "1.3.0", percent: 40.5 },
		{ status: "ready", version: "1.3.0", percent: undefined },
	]);
});

test("cancels a nightly download on switching to stable, and installs none that finishes anyway", async () => {
	// Arrange
	let cancelled = 0;
	const updater = new FakeUpdater((it) => {
		if (it.checks > 1) {
			return upToDate(it);
		}
		it.emit("update-available", { version: "1.3.0-nightly.20261020" });
		it.emit("download-progress", { percent: 10 });
		let finish = () => {};
		const downloadPromise = new Promise<void>((resolve) => {
			finish = resolve;
		});
		return {
			cancellationToken: {
				cancel: () => {
					cancelled += 1;
					finish();
				},
			},
			downloadPromise,
		};
	});
	const { updates } = controller({ updater, channel: "nightly" });
	await updates.check();

	// Act
	await updates.setChannel("stable");
	updater.emit("update-downloaded", { version: "1.3.0-nightly.20261020" });

	// Assert
	expect({ cancelled, state: updates.state }).toMatchObject({
		cancelled: 1,
		state: { status: "idle", channel: "stable" },
	});
});

test("keeps a downloaded update while a run is in progress, and installs it once none is", async () => {
	// Arrange
	let running = true;
	const updater = new FakeUpdater((it) => {
		it.emit("update-downloaded", { version: "1.3.0" });
	});
	const { updates } = controller({
		updater,
		runInProgress: async () => running,
	});
	const before = await updates.shouldInstallOnQuit();
	await updates.check();

	// Act
	const during = await updates.shouldInstallOnQuit();
	running = false;
	const after = await updates.shouldInstallOnQuit();
	updates.install(false);

	// Assert
	expect({ before, during, after }).toEqual({
		before: false,
		during: false,
		after: true,
	});
	expect(updater.installs).toEqual([[true, false]]);
});

test("on Linux outside an AppImage says updates are unavailable", async () => {
	// Arrange
	const { updates } = controller({ platform: "linux", updater: undefined });

	// Act
	await updates.check();

	// Assert
	expect(updates.state.status).toBe("unavailable");
});

async function serveRuns(statuses: readonly string[]) {
	const server = createServer((request, response) => {
		const query = new URL(request.url ?? "/", "http://runs").searchParams;
		const limit = Number(query.get("limit") ?? 50);
		const offset = Number(query.get("offset") ?? 0);
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				items: statuses
					.slice(offset, offset + limit)
					.map((status, index) => ({ id: `run-${offset + index}`, status })),
				total: statuses.length,
				limit,
				offset,
			}),
		);
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	return {
		origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}

test("finds a run in progress on a later page of runs, and none once every run has ended", async () => {
	// Arrange
	const finished = Array.from({ length: 450 }, () => "succeeded");
	const busy = await serveRuns([...finished, "running"]);
	const idle = await serveRuns([...finished, "failed", "cancelled"]);

	// Act
	const found = [
		await isRunInProgress(busy.origin),
		await isRunInProgress(idle.origin),
	];

	// Assert
	expect(found).toEqual([true, false]);
	await busy.close();
	await idle.close();
});

test("reads the token gh prints, and none from a gh that is logged out or missing", () => {
	// Arrange
	const gh = spawnSync("gh", ["--version"], { stdio: "ignore" });
	test.skip(gh.status !== 0, "gh is not installed");
	test.skip(
		process.platform === "win32",
		"A stand-in gh would be a script, which Windows runs only through a shell",
	);
	const loggedOut = mkdtempSync(path.join(scratch, "logged-out-"));
	writeFileSync(
		path.join(loggedOut, "gh"),
		"#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n",
		{ mode: 0o755 },
	);
	const missing = mkdtempSync(path.join(scratch, "missing-"));

	// Act
	const tokens = [
		readGhToken({ ...process.env, GH_TOKEN: TOKEN }),
		readGhToken({ ...process.env, PATH: loggedOut }),
		readGhToken({ ...process.env, PATH: missing }),
	];

	// Assert
	// Never the token itself: on a machine logged in to gh, a failure would print it.
	expect(
		tokens.map((token) =>
			token === TOKEN ? "the token" : token === undefined ? "none" : "another",
		),
	).toEqual(["the token", "none", "none"]);
});
