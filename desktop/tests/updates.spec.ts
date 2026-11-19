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
	PrivateChannelProvider,
	PublicChannelProvider,
} from "../src/update-providers.ts";
import {
	type CheckResult,
	countRunsInProgress,
	type FeedOptions,
	isRunInProgress,
	OWNER,
	REPO,
	readGhToken,
	type UpdateChannel,
	UpdateController,
	type UpdateOptions,
	type Updater,
	type UpdateState,
} from "../src/updates.ts";
import {
	type FakeGitHub,
	type FakeRelease,
	startFakeGitHub,
} from "./fixtures/fake-github.ts";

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
let github: FakeGitHub | undefined;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-updates-"));
});

test.afterEach(async () => {
	await github?.close();
	github = undefined;
	rmSync(scratch, { recursive: true, force: true });
});

function controller(options: Partial<UpdateOptions> = {}) {
	const states: UpdateState[] = [];
	const logged: string[] = [];
	const opened: string[] = [];
	const updates = new UpdateController({
		platform: "win32",
		currentVersion: "1.2.0",
		channel: "stable",
		updater: undefined,
		github: undefined,
		readToken: () => TOKEN,
		runInProgress: async () => false,
		openExternal: async (url) => {
			opened.push(url);
		},
		onState: (state) => states.push(state),
		log: (message) => logged.push(message),
		...options,
	});
	return { updates, states, logged, opened };
}

function asset(name: string): Record<string, string> {
	const file = path.join(scratch, name);
	writeFileSync(file, name);
	return { [name]: file };
}

/** The newest nightly carries no dmg, as on every day but Tuesday. */
function releases(): FakeRelease[] {
	return [
		{
			tag: "v1.3.1-nightly.20261021",
			prerelease: true,
			assets: {
				...asset("tz-ps-composer-1.3.1-nightly.20261021-win-x64.exe"),
				...asset("tz-ps-composer-1.3.1-nightly.20261021-linux-x86_64.AppImage"),
			},
		},
		{
			tag: "v1.3.1-nightly.20261020",
			prerelease: true,
			assets: asset("tz-ps-composer-1.3.1-nightly.20261020-mac-arm64.dmg"),
		},
		{ tag: "v1.3.0", assets: asset("tz-ps-composer-1.3.0-mac-arm64.dmg") },
	];
}

test("checks the private feed with the token gh gives, on the stable channel", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	const { updates, states, logged } = controller({ updater });

	// Act
	await updates.check();

	// Assert
	expect(updater.feeds).toEqual([
		{
			provider: "custom",
			updateProvider: PrivateChannelProvider,
			owner: OWNER,
			repo: REPO,
			updateChannel: "stable",
			token: TOKEN,
		},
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
		provider: "custom",
		updateProvider: PublicChannelProvider,
		owner: OWNER,
		repo: REPO,
		updateChannel: "stable",
	});
	expect(updates.state).toMatchObject({
		status: "unavailable",
		releasesUrl: `https://github.com/${OWNER}/${REPO}/releases`,
	});
	expect(logged).toHaveLength(1);
});

/** electron-updater's own Windows updater, as a packaged app on 1.2.0 has it, sending
 * its requests with Node's http in place of Electron's net. */
function realUpdater(version = "1.2.0"): Updater {
	const updater = new electronUpdater.NsisUpdater(null, {
		version,
		name: "Conductor",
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

test("asks the feed for the nightly channel, and allows the downgrade on switching a nightly to another channel", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	const { updates } = controller({
		updater,
		currentVersion: "1.2.1-nightly.20261019",
		channel: "nightly",
	});
	await updates.check();
	const nightly = {
		channel: updater.feeds.at(-1)?.updateChannel,
		allowDowngrade: updater.allowDowngrade,
	};

	// Act
	await updates.setChannel("rc");

	// Assert
	expect(nightly).toEqual({ channel: "nightly", allowDowngrade: false });
	expect({
		channel: updater.feeds.at(-1)?.updateChannel,
		allowPrerelease: updater.allowPrerelease,
		allowDowngrade: updater.allowDowngrade,
		checks: updater.checks,
		state: updates.state.channel,
	}).toEqual({
		channel: "rc",
		allowPrerelease: false,
		allowDowngrade: true,
		checks: 2,
		state: "rc",
	});
});

/** Each pre-release label newest in turn, so a channel that took the first pre-release
 * would take another label's. The highest version is a nightly whose number is no date,
 * which no channel takes. Each release carries its metadata under its label's names, and
 * a nightly also latest*.yml copies, here naming another version, as the decoy an app
 * that read them would offer. */
function mixedReleases(): FakeRelease[] {
	const release = (tag: string, prerelease = true): FakeRelease => {
		const version = tag.slice(1);
		const label = version.includes("-") ? version.split(/[-.]/)[3] : "latest";
		const installer = `tz-ps-composer-${version}-win-x64.exe`;
		return {
			tag,
			prerelease,
			assets: {
				...asset(installer),
				...(label === "nightly"
					? metadataFiles("9.9.9", installer, "latest")
					: {}),
				...metadataFiles(version, installer, label),
			},
		};
	};
	return [
		release("v1.3.2-nightly.1"),
		release("v1.3.1-nightly.20261103"),
		release("v1.4.0-beta.2"),
		release("v1.3.0-rc.2"),
		release("v1.3.1-nightly.20261102"),
		release("v1.3.0-rc.1"),
		release("v1.2.0", false),
	];
}

/** Under each platform's name: the provider asks for the one of the host it runs on. */
function metadataFiles(
	version: string,
	installer: string,
	label = "latest",
): Record<string, string> {
	const file = path.join(scratch, `${label}-${version}.yml`);
	writeFileSync(
		file,
		`version: ${version}\nfiles:\n  - url: ${installer}\n    sha512: none\n    size: 1\npath: ${installer}\nsha512: none\n`,
	);
	return Object.fromEntries(
		[".yml", "-linux.yml", "-mac.yml"].map((suffix) => [
			`${label}${suffix}`,
			file,
		]),
	);
}

for (const feed of ["public", "private"] as const) {
	test(`through the ${feed} feed each channel takes its own newest release, never another label's`, async () => {
		// Arrange
		github = await startFakeGitHub({
			releases: mixedReleases(),
			...(feed === "private" ? { token: TOKEN } : {}),
		});
		const offered = async (channel: UpdateChannel) => {
			const updater = realUpdater();
			const { updates, states } = controller({
				updater,
				github: github?.url,
				channel,
				readToken: () => (feed === "private" ? TOKEN : undefined),
			});
			// The offer is what the test is after; the stand-in installer is no download.
			updater.autoDownload = false;
			await updates.check();
			return states.find((state) => state.status === "available")?.version;
		};

		// Act
		const versions = {
			stable: await offered("stable"),
			rc: await offered("rc"),
			beta: await offered("beta"),
			nightly: await offered("nightly"),
		};

		// Assert
		expect(versions).toEqual({
			stable: undefined,
			rc: "1.3.0-rc.2",
			beta: "1.4.0-beta.2",
			nightly: "1.3.1-nightly.20261103",
		});
	});
}

for (const feed of ["public", "private"] as const) {
	test(`through the ${feed} feed the stable channel finds a release past the first page of releases`, async () => {
		// Arrange
		const candidates = Array.from(
			{ length: 100 },
			(_, index): FakeRelease => ({
				tag: `v1.4.0-rc.${100 - index}`,
				prerelease: true,
			}),
		);
		github = await startFakeGitHub({
			releases: [
				...candidates,
				{
					tag: "v1.3.0",
					assets: {
						...asset("tz-ps-composer-1.3.0-win-x64.exe"),
						...metadataFiles("1.3.0", "tz-ps-composer-1.3.0-win-x64.exe"),
					},
				},
			],
			...(feed === "private" ? { token: TOKEN } : {}),
		});
		const updater = realUpdater();
		const { updates, states } = controller({
			updater,
			github: github.url,
			readToken: () => (feed === "private" ? TOKEN : undefined),
		});
		updater.autoDownload = false;

		// Act
		await updates.check();

		// Assert
		expect(states.find((state) => state.status === "available")?.version).toBe(
			"1.3.0",
		);
	});
}

test("through the feed a release candidate is offered the release it was building towards", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: [
			{ tag: "v1.3.1-nightly.20261103", prerelease: true },
			{
				tag: "v1.3.0",
				assets: {
					...asset("tz-ps-composer-1.3.0-win-x64.exe"),
					...metadataFiles("1.3.0", "tz-ps-composer-1.3.0-win-x64.exe"),
				},
			},
			{ tag: "v1.3.0-rc.2", prerelease: true },
		],
		token: TOKEN,
	});
	const updater = realUpdater("1.3.0-rc.2");
	const { updates, states } = controller({
		updater,
		github: github.url,
		channel: "rc",
		currentVersion: "1.3.0-rc.2",
	});
	updater.autoDownload = false;

	// Act
	await updates.check();

	// Assert
	expect(states.find((state) => state.status === "available")?.version).toBe(
		"1.3.0",
	);
});

for (const feed of ["public", "private"] as const) {
	test(`through the ${feed} feed a channel with no release is up to date, in one log line`, async () => {
		// Arrange
		github = await startFakeGitHub({
			releases: [{ tag: "v1.3.1-nightly.20261103", prerelease: true }],
			...(feed === "private" ? { token: TOKEN } : {}),
		});
		const { updates, logged } = controller({
			updater: realUpdater(),
			github: github.url,
			channel: "beta",
			readToken: () => (feed === "private" ? TOKEN : undefined),
		});

		// Act
		await updates.check();

		// Assert
		expect(updates.state.status).toBe("idle");
		expect(logged).toEqual(["No beta release to update to"]);
	});
}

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

test("on macOS offers the newest release on the channel that carries an arm64 dmg", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases(), token: TOKEN });
	const nightly = controller({
		platform: "darwin",
		github: github.url,
		channel: "nightly",
	});
	const stable = controller({ platform: "darwin", github: github.url });

	// Act
	await nightly.updates.check();
	await stable.updates.check();
	await nightly.updates.openDownload();

	// Assert
	expect(nightly.updates.state).toMatchObject({
		status: "available",
		version: "1.3.1-nightly.20261020",
	});
	expect(stable.updates.state).toMatchObject({
		status: "available",
		version: "1.3.0",
	});
	expect(nightly.opened).toEqual([
		`${github.url}/${OWNER}/${REPO}/releases/tag/v1.3.1-nightly.20261020`,
	]);
	expect(github.requests.every((request) => request.authorized)).toBe(true);
});

test("on macOS switching to nightly offers the newest nightly", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases(), token: TOKEN });
	const { updates } = controller({
		platform: "darwin",
		github: github.url,
		currentVersion: "1.3.0",
	});
	await updates.check();
	const onStable = updates.state.status;

	// Act
	await updates.setChannel("nightly");

	// Assert
	expect(onStable).toBe("idle");
	expect(updates.state).toMatchObject({
		status: "available",
		channel: "nightly",
		version: "1.3.1-nightly.20261020",
	});
});

test("on macOS skips a draft release", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: [
			{
				tag: "v1.4.0",
				draft: true,
				assets: asset("tz-ps-composer-1.4.0-mac-arm64.dmg"),
			},
			{ tag: "v1.3.0", assets: asset("tz-ps-composer-1.3.0-mac-arm64.dmg") },
		],
		token: TOKEN,
	});
	const { updates } = controller({
		platform: "darwin",
		github: github.url,
		currentVersion: "1.3.0",
	});

	// Act
	await updates.check();

	// Assert
	expect(updates.state.status).toBe("idle");
});

test("on macOS a nightly running on stable is offered the older stable release", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases(), token: TOKEN });
	const { updates } = controller({
		platform: "darwin",
		github: github.url,
		currentVersion: "1.3.1-nightly.20261020",
	});

	// Act
	await updates.check();

	// Assert
	expect(updates.state).toMatchObject({
		status: "available",
		version: "1.3.0",
	});
});

test("on macOS a release page outside the releases page opens the releases page", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: [
			{
				tag: "v1.4.0",
				htmlUrl: "file:///Applications/Calculator.app",
				assets: asset("tz-ps-composer-1.4.0-mac-arm64.dmg"),
			},
		],
		token: TOKEN,
	});
	const { updates, opened } = controller({
		platform: "darwin",
		github: github.url,
	});
	await updates.check();

	// Act
	await updates.openDownload();

	// Assert
	expect(opened).toEqual([`${github.url}/${OWNER}/${REPO}/releases`]);
});

test("on macOS with no token says updates are unavailable on a private repository", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases(), token: TOKEN });
	const { updates } = controller({
		platform: "darwin",
		github: github.url,
		readToken: () => undefined,
	});

	// Act
	await updates.check();

	// Assert
	expect(updates.state).toMatchObject({
		status: "unavailable",
		releasesUrl: `${github.url}/${OWNER}/${REPO}/releases`,
	});
	expect(github.requests.some((request) => request.authorized)).toBe(false);
});

test("on macOS an answer that is not JSON ends the check in an error", async () => {
	// Arrange
	const server = createServer((_request, response) => {
		response.setHeader("content-type", "application/json");
		response.end("<html>not json");
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { updates } = controller({
		platform: "darwin",
		github: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
	});

	// Act
	await updates.check();
	await new Promise((resolve) => server.close(resolve));

	// Assert
	expect(updates.state.status).toBe("error");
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

test("answers that a run is in progress from the first page, though a later page fails", async () => {
	// Arrange
	const server = createServer((request, response) => {
		const offset = Number(
			new URL(request.url ?? "/", "http://runs").searchParams.get("offset"),
		);
		response.statusCode = offset === 0 ? 200 : 500;
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				items: [{ id: "run-0", status: "running" }],
				total: 1000,
			}),
		);
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// Act
	const found = await isRunInProgress(origin);

	// Assert
	expect(found).toBe(true);
	await new Promise((resolve) => server.close(resolve));
});

test("counts the runs queued or running across every page of runs", async () => {
	// Arrange
	const finished = Array.from({ length: 450 }, () => "succeeded");
	const busy = await serveRuns([
		"running",
		...finished,
		"queued",
		"failed",
		"running",
	]);

	// Act
	const count = await countRunsInProgress(busy.origin);

	// Assert
	expect(count).toBe(3);
	await busy.close();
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
