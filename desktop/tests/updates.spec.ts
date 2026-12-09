import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import electronUpdater from "electron-updater";
import { LogFile, updaterLogger } from "../src/desktop-log.ts";
import { QuitSequence } from "../src/quitting.ts";
import { PublicChannelProvider } from "../src/update-providers.ts";
import {
	type CheckResult,
	cannotInstallInPlace,
	countRunsInProgress,
	type FeedOptions,
	InstallFailed,
	isRunInProgress,
	OWNER,
	REPO,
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

class FakeUpdater extends EventEmitter implements Updater {
	channel: string | null = null;
	allowPrerelease = false;
	allowDowngrade = false;
	autoDownload = true;
	autoInstallOnAppQuit = true;
	autoRunAppAfterInstall = true;
	readonly feeds: FeedOptions[] = [];
	readonly installs: [boolean | undefined, boolean | undefined][] = [];
	checks = 0;
	onInstall = () => {};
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
		this.onInstall();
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
	const errors: string[] = [];
	const opened: string[] = [];
	const updates = new UpdateController({
		platform: "win32",
		currentVersion: "1.2.0",
		channel: "stable",
		updater: undefined,
		github: undefined,
		runInProgress: async () => false,
		openExternal: async (url) => {
			opened.push(url);
		},
		onState: (state) => states.push(state),
		log: (message) => logged.push(message),
		logError: (message) => {
			logged.push(message);
			errors.push(message);
		},
		...options,
	});
	return { updates, states, logged, errors, opened };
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

test("checks the public feed on the stable channel", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	const { updates, states } = controller({ updater });

	// Act
	await updates.check();

	// Assert
	expect(updater.feeds).toEqual([
		{
			provider: "custom",
			updateProvider: PublicChannelProvider,
			owner: OWNER,
			repo: REPO,
			updateChannel: "stable",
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
});

test("a feed with no metadata for the channel is up to date", async () => {
	// Arrange
	const updater = new FakeUpdater(notFound);
	const { updates, logged } = controller({ updater });

	// Act
	await updates.check();

	// Assert
	expect(updates.state.status).toBe("idle");
	expect(logged).toEqual([
		"No stable release to update to: Cannot find latest.yml in the latest release artifacts: 404",
	]);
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

test("reports a check that cannot reach GitHub, is refused or finds no repository as failed", async () => {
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
	}).toEqual({ closed: "error", unauthorized: "error", missing: "error" });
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

test("through the feed each channel takes its own newest release, never another label's", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: mixedReleases(),
	});
	const offered = async (channel: UpdateChannel) => {
		const updater = realUpdater();
		const { updates, states } = controller({
			updater,
			github: github?.url,
			channel,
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

test("through the feed the stable channel finds a release past the first page of releases", async () => {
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
	});
	const updater = realUpdater();
	const { updates, states } = controller({
		updater,
		github: github.url,
	});
	updater.autoDownload = false;

	// Act
	await updates.check();

	// Assert
	expect(states.find((state) => state.status === "available")?.version).toBe(
		"1.3.0",
	);
});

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

test("through the feed a channel with no release is up to date, in one log line", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: [{ tag: "v1.3.1-nightly.20261103", prerelease: true }],
	});
	const { updates, logged } = controller({
		updater: realUpdater(),
		github: github.url,
		channel: "beta",
	});

	// Act
	await updates.check();

	// Assert
	expect(updates.state.status).toBe("idle");
	expect(logged).toEqual(["No beta release to update to"]);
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

test("a download that fails ends in an error, and leaves no rejection unhandled", async () => {
	// Arrange
	const unhandled: unknown[] = [];
	const record = (reason: unknown) => unhandled.push(reason);
	process.on("unhandledRejection", record);
	const failure = new Error("the download failed");
	const updater = new FakeUpdater((it) => {
		it.emit("update-available", { version: "1.3.0" });
		const downloadPromise = Promise.reject(failure);
		setImmediate(() => it.emit("error", failure));
		return { cancellationToken: { cancel: () => {} }, downloadPromise };
	});
	const { updates } = controller({ updater });

	// Act
	await updates.check();
	await new Promise((resolve) => setTimeout(resolve, 20));
	process.off("unhandledRejection", record);

	// Assert
	expect({ status: updates.state.status, unhandled }).toEqual({
		status: "error",
		unhandled: [],
	});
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
	const before = await updates.checkInstall();
	await updates.check();

	// Act
	const during = await updates.checkInstall();
	running = false;
	const after = await updates.checkInstall();
	updates.hold();
	void updates.install(false);

	// Assert
	expect({ before, during, after }).toEqual({
		before: "nothing",
		during: "running",
		after: "install",
	});
	expect(updater.installs).toEqual([[true, false]]);
});

test("on a signed Mac a check goes to the feed, and the downloaded update becomes ready", async () => {
	// Arrange
	const updater = new FakeUpdater((it) => {
		it.emit("update-available", { version: "1.3.0" });
		it.emit("update-downloaded", { version: "1.3.0" });
	});
	const { updates } = controller({
		platform: "darwin",
		updater,
		github: "http://127.0.0.1:9",
	});

	// Act
	await updates.check();

	// Assert
	expect(updater.feeds).toHaveLength(1);
	expect(updates.state).toMatchObject({ status: "ready", version: "1.3.0" });
});

// What Electron's autoUpdater gives MacUpdater for Squirrel.Mac's NSError.
const SIGNATURE_REJECTED = { domain: "SQRLCodeSignatureErrorDomain", code: -1 };

function macUpdater(): FakeUpdater {
	return new FakeUpdater((it) => {
		if (it.checks === 1) {
			it.emit("update-downloaded", { version: "1.3.0" });
		}
	});
}

test("on a Mac, a restart sets the updater's autoRunAppAfterInstall, and a quit clears it", async () => {
	// Arrange
	const restarting = macUpdater();
	const quitting = macUpdater();
	for (const updater of [restarting, quitting]) {
		const { updates } = controller({ platform: "darwin", updater });
		await updates.check();
		updates.hold();

		// Act
		void updates.install(updater === restarting);
	}

	// Assert
	expect({
		restart: restarting.autoRunAppAfterInstall,
		quit: quitting.autoRunAppAfterInstall,
		installs: restarting.installs.length + quitting.installs.length,
	}).toEqual({ restart: true, quit: false, installs: 2 });
});

test("on a Mac, an install macOS refuses rejects, records the version, and points the download at its release's page", async () => {
	// Arrange
	const updater = macUpdater();
	updater.onInstall = () =>
		setImmediate(() => {
			updater.emit("checking-for-update");
			updater.emit(
				"error",
				Object.assign(
					new Error("Code signature did not pass"),
					SIGNATURE_REJECTED,
				),
			);
		});
	const refused: string[] = [];
	const { updates, opened, logged } = controller({
		platform: "darwin",
		updater,
		onRefused: (version) => refused.push(version),
	});
	await updates.check();
	updates.hold();

	// Act
	const refusal = await updates.install(false).then(
		() => "installed",
		(error: Error) => error.message,
	);
	await updates.openDownload();

	// Assert
	expect({
		refusal,
		refused,
		state: updates.state,
		opened,
		logged,
	}).toMatchObject({
		refusal: "Code signature did not pass",
		refused: ["1.3.0"],
		state: { status: "error", version: "1.3.0" },
		opened: [`https://github.com/${OWNER}/${REPO}/releases/tag/v1.3.0`],
		logged: [
			"macOS refused the update to 1.3.0 (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		],
	});
});

test("on a Mac, an install that neither quits nor fails in time rejects as timed out, leaves no release page to read as a refusal, records nothing, and a late error changes nothing", async () => {
	// Arrange
	const updater = macUpdater();
	const refused: string[] = [];
	const { updates, logged, errors } = controller({
		platform: "darwin",
		updater,
		installTimeoutMs: 20,
		onRefused: (version) => refused.push(version),
	});
	await updates.check();
	updates.hold();

	// Act
	const refusal = await updates.install(false).then(
		() => "installed",
		(error: Error) =>
			error instanceof InstallFailed && error.failure === "timed-out"
				? error.message
				: "not a timeout",
	);
	updater.emit(
		"error",
		Object.assign(new Error("Code signature did not pass"), SIGNATURE_REJECTED),
	);

	// Assert
	const { status, version, downloadUrl } = updates.state;
	expect({
		refusal,
		refused,
		state: { status, version, downloadUrl },
		logged,
		errors,
	}).toEqual({
		refusal: "macOS did not install 1.3.0 within 0.02 s",
		refused: [],
		state: { status: "error", version: "1.3.0", downloadUrl: undefined },
		logged: [
			"macOS did not install 1.3.0 within 0.02 s",
			"After the install had ended, the updater failed (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		],
		errors: [
			"macOS did not install 1.3.0 within 0.02 s",
			"After the install had ended, the updater failed (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		],
	});
});

test("on a Mac, a cancelled administrator prompt shows the failure and logs it, but records nothing, so a fresh start installs the version again", async () => {
	// Arrange
	const updater = macUpdater();
	updater.onInstall = () =>
		setImmediate(() =>
			updater.emit(
				"error",
				Object.assign(
					new Error(
						"The operation couldn't be completed. (OSStatus error -60006.)",
					),
					{ domain: "NSOSStatusErrorDomain", code: -60006 },
				),
			),
		);
	const refused: string[] = [];
	const { updates, logged } = controller({
		platform: "darwin",
		updater,
		onRefused: (version) => refused.push(version),
	});
	await updates.check();
	updates.hold();
	const failure = await updates.install(false).then(
		() => "installed",
		(error: InstallFailed) => error.failure,
	);
	const again = macUpdater();
	const fresh = controller({
		platform: "darwin",
		updater: again,
		refusedVersions: refused,
	});
	await fresh.updates.check();

	// Act
	fresh.updates.hold();
	void fresh.updates.install(false);

	// Assert
	expect({
		failure,
		refused,
		downloadUrl: updates.state.downloadUrl,
		installs: again.installs.length,
		logged,
	}).toEqual({
		failure: "failed",
		refused: [],
		downloadUrl: undefined,
		installs: 1,
		logged: [
			"macOS did not install 1.3.0 (NSOSStatusErrorDomain -60006): The operation couldn't be completed. (OSStatus error -60006.)",
		],
	});
});

test("on a Mac, a refusal, a timeout and a failure each leave one line in the desktop log, with Squirrel.Mac's domain and code", async () => {
	// Arrange
	const file = path.join(scratch, "logs", "desktop.log");
	const log = new LogFile(() => file);
	const logger = updaterLogger(log, {
		info: () => {},
		debug: () => {},
		warn: () => {},
		error: () => {},
	});
	const nativeErrors = {
		refused: Object.assign(
			new Error("Code signature did not pass"),
			SIGNATURE_REJECTED,
		),
		failed: Object.assign(
			new Error(
				"The operation couldn't be completed. (OSStatus error -60006.)",
			),
			{ domain: "NSOSStatusErrorDomain", code: -60006 },
		),
		"timed-out": undefined,
	};

	// Act
	for (const nativeError of Object.values(nativeErrors)) {
		const updater = macUpdater();
		updater.onInstall = () =>
			setImmediate(() => {
				if (nativeError !== undefined) {
					// As MacUpdater does with Squirrel.Mac's error.
					logger.warn(nativeError);
					updater.emit("error", nativeError);
				}
			});
		const { updates } = controller({
			platform: "darwin",
			updater,
			installTimeoutMs: 20,
			log: (message) => log.append("INFO", message),
			logError: (message) => log.append("ERROR", message),
		});
		await updates.check();
		updates.hold();
		await updates.install(false).catch(() => {});
	}

	// Assert
	const written = readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => line.replace(/^\S+ /, ""));
	expect(written).toEqual([
		"ERROR macOS refused the update to 1.3.0 (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		"ERROR macOS did not install 1.3.0 (NSOSStatusErrorDomain -60006): The operation couldn't be completed. (OSStatus error -60006.)",
		"ERROR macOS did not install 1.3.0 within 0.02 s",
	]);
});

test("a failed check, a refusal, a timeout, another failed install and an installer that does not start are logged as errors, and a channel with nothing on it is not", async () => {
	// Arrange
	const nativeError = (error: Error) => (updater: FakeUpdater) => {
		updater.onInstall = () => setImmediate(() => updater.emit("error", error));
		return updater;
	};
	const scenarios = {
		check: controller({
			updater: new FakeUpdater((it) => {
				it.emit("error", new Error("socket hang up"));
			}),
		}),
		refused: controller({
			platform: "darwin",
			updater: nativeError(
				Object.assign(
					new Error("Code signature did not pass"),
					SIGNATURE_REJECTED,
				),
			)(macUpdater()),
		}),
		"timed-out": controller({
			platform: "darwin",
			updater: macUpdater(),
			installTimeoutMs: 20,
		}),
		failed: controller({
			platform: "darwin",
			updater: nativeError(new Error("Cancelled"))(macUpdater()),
		}),
		installer: controller({
			platform: "win32",
			updater: (() => {
				const updater = new FakeUpdater((it) => {
					it.emit("update-downloaded", { version: "1.3.0" });
				});
				updater.onInstall = () =>
					updater.emit("error", new Error("No update filepath provided"));
				return updater;
			})(),
		}),
		"nothing on the channel": controller({
			updater: new FakeUpdater(notFound),
		}),
	};

	// Act
	for (const [name, { updates }] of Object.entries(scenarios)) {
		await updates.check();
		if (name !== "check" && name !== "nothing on the channel") {
			updates.hold();
			await updates.install(false).catch(() => {});
		}
	}

	// Assert
	expect(
		Object.fromEntries(
			Object.entries(scenarios).map(([name, { errors }]) => [name, errors]),
		),
	).toEqual({
		check: ["The update failed: socket hang up"],
		refused: [
			"macOS refused the update to 1.3.0 (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		],
		"timed-out": ["macOS did not install 1.3.0 within 0.02 s"],
		failed: ["macOS did not install 1.3.0: Cancelled"],
		installer: [
			"The installer for 1.3.0 did not start: No update filepath provided",
		],
		"nothing on the channel": [],
	});
});

test("each line written from an error carries its first line only", async () => {
	// Arrange
	const stack =
		"\n    at GitHubProvider.getLatestVersion (GitHubProvider.js:173:19)";
	const failing = (message: string, code: string) => (it: FakeUpdater) => {
		it.emit("error", Object.assign(new Error(message), { code }));
		return undefined;
	};
	const installing = (platform: NodeJS.Platform, error: Error) => {
		const updater = macUpdater();
		updater.onInstall = () =>
			platform === "darwin"
				? setImmediate(() => updater.emit("error", error))
				: updater.emit("error", error);
		return controller({ platform, updater });
	};
	const scenarios = {
		offline: controller({
			updater: new FakeUpdater(
				failing(
					`Unable to find latest version on GitHub, please ensure a production release exists: HttpError: 403${stack}`,
					"ERR_UPDATER_LATEST_VERSION_NOT_FOUND",
				),
			),
		}),
		feed: controller({
			updater: new FakeUpdater(
				failing(
					`Invalid feed, Error: unexpected end\nXML:\n${"<feed/>".repeat(50)}`,
					"ERR_UPDATER_INVALID_RELEASE_FEED",
				),
			),
		}),
		"channel file": controller({
			updater: new FakeUpdater(
				failing(
					`Cannot find latest.yml in the latest release artifacts: HttpError: 404${stack}`,
					"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
				),
			),
		}),
		refused: installing(
			"darwin",
			Object.assign(
				new Error(`Code signature did not pass${stack}`),
				SIGNATURE_REJECTED,
			),
		),
		installer: installing(
			"win32",
			new Error(`No update filepath provided${stack}`),
		),
	};
	const late = macUpdater();
	const lateUpdates = controller({
		platform: "darwin",
		updater: late,
		installTimeoutMs: 20,
	});

	// Act
	for (const [name, { updates }] of Object.entries(scenarios)) {
		await updates.check();
		if (name === "refused" || name === "installer") {
			updates.hold();
			await updates.install(false).catch(() => {});
		}
	}
	await lateUpdates.updates.check();
	lateUpdates.updates.hold();
	await lateUpdates.updates.install(false).catch(() => {});
	late.emit("error", new Error(`Squirrel gave up${stack}`));

	// Assert
	expect({
		...Object.fromEntries(
			Object.entries(scenarios).map(([name, { logged }]) => [name, logged]),
		),
		late: lateUpdates.logged,
	}).toEqual({
		offline: [
			"The update failed: Unable to find latest version on GitHub, please ensure a production release exists: HttpError: 403",
		],
		feed: ["The update failed: Invalid feed, Error: unexpected end"],
		"channel file": [
			"No stable release to update to: Cannot find latest.yml in the latest release artifacts: HttpError: 404",
		],
		refused: [
			"macOS refused the update to 1.3.0 (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
		],
		installer: [
			"The installer for 1.3.0 did not start: No update filepath provided",
		],
		late: [
			"macOS did not install 1.3.0 within 0.02 s",
			"After the install had ended, the updater failed: Squirrel gave up",
		],
	});
});

test("a full download that fails its checksum is written once, as the app's own line", async () => {
	// Arrange
	const file = path.join(scratch, "logs", "desktop.log");
	const log = new LogFile(() => file);
	const logger = updaterLogger(log, {
		info: () => {},
		debug: () => {},
		warn: () => {},
		error: () => {},
	});
	// As AppUpdater.executeDownload does in electron-updater 6.8.11.
	const updater = new FakeUpdater((it) => {
		logger.warn(
			"sha512 checksum mismatch after full download of tz-ps-conductor-1.3.0-win-x64.exe: the downloaded file is corrupted or the published update metadata does not match the uploaded file",
		);
		it.emit(
			"error",
			Object.assign(
				new Error("sha512 checksum mismatch, expected abc, got def"),
				{ code: "ERR_CHECKSUM_MISMATCH" },
			),
		);
		return undefined;
	});
	const { updates } = controller({
		updater,
		log: (message) => log.append("INFO", message),
		logError: (message) => log.append("ERROR", message),
	});

	// Act
	await updates.check();

	// Assert
	expect(
		readFileSync(file, "utf8")
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => line.replace(/^\S+ /, "")),
	).toEqual([
		"ERROR The update failed: sha512 checksum mismatch, expected abc, got def",
	]);
});

test("on a Mac, a refusal that cannot be saved still rejects", async () => {
	// Arrange
	const updater = macUpdater();
	updater.onInstall = () =>
		setImmediate(() =>
			updater.emit(
				"error",
				Object.assign(
					new Error("Code signature did not pass"),
					SIGNATURE_REJECTED,
				),
			),
		);
	const { updates, errors } = controller({
		platform: "darwin",
		updater,
		onRefused: () => {
			throw new Error("ENOSPC: no space left on device");
		},
	});
	await updates.check();
	updates.hold();

	// Act
	const refusal = await updates.install(false).then(
		() => "installed",
		(error: Error) => error.message,
	);

	// Assert
	expect({ refusal, status: updates.state.status, errors }).toEqual({
		refusal: "Code signature did not pass",
		status: "error",
		errors: [
			"macOS refused the update to 1.3.0 (SQRLCodeSignatureErrorDomain -1): Code signature did not pass",
			"The refusal of 1.3.0 was not saved: ENOSPC: no space left on device",
		],
	});
});

test("while an update is held, checks and channel switches change nothing, even after an error", async () => {
	// Arrange
	const updater = macUpdater();
	const { updates } = controller({ platform: "darwin", updater });
	await updates.check();
	updates.hold();

	// Act
	await updates.setChannel("nightly");
	const held = updates.state;
	updater.onInstall = () => updater.emit("error", new Error("refused"));
	await updates.install(false).catch(() => {});
	await updates.check();

	// Assert
	expect({
		checks: updater.checks,
		held,
		channel: updates.state.channel,
	}).toMatchObject({
		checks: 1,
		held: { status: "ready", version: "1.3.0" },
		channel: "stable",
	});
});

test("a channel switch under way when the update is held keeps the channel", async () => {
	// Arrange
	let finish = () => {};
	const updater = new FakeUpdater((it) => {
		it.emit("update-downloaded", { version: "1.3.0" });
		return {
			cancellationToken: { cancel: () => {} },
			downloadPromise: new Promise<void>((resolve) => {
				finish = resolve;
			}),
		};
	});
	const { updates } = controller({ platform: "darwin", updater });
	await updates.check();

	// Act
	const switching = updates.setChannel("nightly");
	const held = updates.hold();
	finish();
	await switching;

	// Assert
	expect({ held: held?.version, state: updates.state }).toMatchObject({
		held: "1.3.0",
		state: { status: "ready", channel: "stable" },
	});
});

test("a channel switch is accepted, and declined while an update is held", async () => {
	// Arrange
	const updater = macUpdater();
	const { updates } = controller({ platform: "darwin", updater });
	const accepted = await updates.setChannel("stable");
	await updates.check();
	updates.hold();

	// Act
	const declined = await updates.setChannel("nightly");

	// Assert
	expect({ accepted, declined }).toEqual({ accepted: true, declined: false });
});

test("runs that cannot be counted are not taken for none", async () => {
	// Arrange
	const updater = macUpdater();
	const { updates, logged } = controller({
		updater,
		runInProgress: async () => {
			throw new Error("GET /api/runs answered 503");
		},
	});
	await updates.check();

	// Act
	const check = await updates.checkInstall();

	// Assert
	expect({ check, logged }).toEqual({
		check: "unchecked",
		logged: [
			"The runs could not be counted, so 1.3.0 installs at a later quit: GET /api/runs answered 503",
		],
	});
});

test("a copy that cannot install in place needs moving while an update is available, downloading or ready, and one that can does not", async () => {
	// Arrange
	const answers: Record<string, boolean[]> = { readOnly: [], writable: [] };
	for (const [name, canInstall] of [
		["readOnly", false],
		["writable", true],
	] as const) {
		const updater = new FakeUpdater((it) => {
			it.emit("update-available", { version: "1.3.0" });
			answers[name]?.push(updates.needsMove);
			it.emit("download-progress", { percent: 50 });
			answers[name]?.push(updates.needsMove);
			it.emit("update-downloaded", { version: "1.3.0" });
		});
		const { updates } = controller({
			platform: "darwin",
			updater,
			canInstall: () => canInstall,
		});

		// Act
		await updates.check();
		answers[name]?.push(updates.needsMove);
	}

	// Assert
	expect(answers).toEqual({
		readOnly: [true, true, true],
		writable: [false, false, false],
	});
});

test("on Windows, an installer that cannot start rejects the install instead of letting the app quit", async () => {
	// Arrange
	const updater = new FakeUpdater((it) => {
		it.emit("update-downloaded", { version: "1.3.0" });
	});
	// As BaseUpdater.install does when the installer path is gone: `error`, then no quit.
	updater.onInstall = () =>
		updater.emit(
			"error",
			new Error("No update filepath provided, can't quit and install"),
		);
	const { updates, logged } = controller({ platform: "win32", updater });
	await updates.check();
	updates.hold();

	// Act
	const failure = await updates.install(true).then(
		() => "installed",
		(error: InstallFailed) => error.failure,
	);

	// Assert
	expect({ failure, status: updates.state.status, logged }).toEqual({
		failure: "failed",
		status: "error",
		logged: [
			"The installer for 1.3.0 did not start: No update filepath provided, can't quit and install",
		],
	});
});

test("a copy that cannot install in place, as after Not Now on screen A, quits without installing", async () => {
	// Arrange
	const updater = macUpdater();
	const { updates } = controller({
		platform: "darwin",
		updater,
		canInstall: () => false,
	});
	await updates.check();
	let exited = () => {};
	const exit = new Promise<void>((resolve) => {
		exited = resolve;
	});
	const quitting = new QuitSequence({
		hold: () => updates.hold(),
		checkInstall: () => updates.checkInstall(),
		release: () => updates.release(),
		leavePages: async () => true,
		showStatus: () => {},
		restorePages: () => {},
		stopBackend: async () => {},
		install: (restart) => updates.install(restart),
		showInstallFailed: async () => {},
		showRunInProgress: async () => {},
		askInstallAnyway: async () => false,
		relaunch: () => {},
		exit: () => exited(),
		log: () => {},
	});

	// Act
	quitting.beforeQuit();
	await exit;

	// Assert
	expect({ ready: updates.state.status, installs: updater.installs }).toEqual({
		ready: "ready",
		installs: [],
	});
});

test("an update that is no longer ready once the runs are counted is not installed", async () => {
	// Arrange
	const updater = macUpdater();
	let answer = (_running: boolean) => {};
	const { updates } = controller({
		platform: "darwin",
		updater,
		runInProgress: () =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	});
	await updates.check();

	// Act
	const install = updates.checkInstall();
	await updates.setChannel("nightly");
	answer(false);

	// Assert
	expect({ install: await install, held: updates.hold() }).toEqual({
		install: "nothing",
		held: undefined,
	});
});

test("on a Mac, a version macOS refused before ends in an error with its release page as soon as the check finds it, and a newer one becomes ready", async () => {
	// Arrange
	let offer = "1.3.0";
	let downloaded: Promise<void> = Promise.resolve();
	// As AppUpdater does: `update-available`, then the download in the background.
	const updater = new FakeUpdater((it) => {
		const version = offer;
		it.emit("update-available", { version });
		it.emit("download-progress", { percent: 10 });
		downloaded = new Promise<void>((resolve) =>
			setImmediate(() => {
				it.emit("update-downloaded", { version });
				resolve();
			}),
		);
		return {
			cancellationToken: { cancel: () => {} },
			downloadPromise: downloaded,
		};
	});
	const { updates, logged } = controller({
		platform: "darwin",
		updater,
		refusedVersions: ["1.2.9", "1.3.0"],
	});

	// Act
	await updates.check();
	const refusedAgain = updates.state;
	await downloaded;
	offer = "1.3.1";
	await updates.check();
	await downloaded;

	// Assert
	expect({ refusedAgain, now: updates.state, logged }).toMatchObject({
		refusedAgain: {
			status: "error",
			version: "1.3.0",
			downloadUrl: `https://github.com/${OWNER}/${REPO}/releases/tag/v1.3.0`,
		},
		now: { status: "ready", version: "1.3.1" },
		logged: [
			"macOS refused 1.3.0 before, so it is not installed: its signature check failed (SQRLCodeSignatureErrorDomain -1)",
		],
	});
});

test("a channel switch answers before its update check ends", async () => {
	// Arrange
	const updater = new FakeUpdater(upToDate);
	let checked = () => {};
	updater.checkForUpdates = () =>
		new Promise((resolve) => {
			checked = () => resolve({});
		});
	const { updates } = controller({ updater });

	// Act
	const answer = await Promise.race([
		updates.setChannel("nightly"),
		new Promise((resolve) =>
			setTimeout(() => resolve("waited for the check"), 500),
		),
	]);
	checked();

	// Assert
	expect({ answer, channel: updates.state.channel }).toEqual({
		answer: true,
		channel: "nightly",
	});
});

test("an app on its disk image or translocated cannot install in place; one the user may not write to can", () => {
	// Arrange
	const refuse = (code: string) => () => {
		throw Object.assign(new Error(code), { code });
	};

	// Act
	const answers = {
		diskImage: cannotInstallInPlace(
			"/Volumes/Conductor/Conductor.app",
			refuse("EROFS"),
		),
		translocated: cannotInstallInPlace(
			"/private/var/folders/xy/T/AppTranslocation/0A1B/d/Conductor.app",
			() => {},
		),
		notOwned: cannotInstallInPlace(
			"/Volumes/Shared/Conductor.app",
			refuse("EACCES"),
		),
		writable: cannotInstallInPlace(scratch),
	};

	// Assert
	expect(answers).toEqual({
		diskImage: true,
		translocated: true,
		notOwned: false,
		writable: false,
	});
});

test("on Linux outside an AppImage says updates are unavailable", async () => {
	// Arrange
	const { updates } = controller({ platform: "linux", updater: undefined });

	// Act
	await updates.check();

	// Assert
	expect(updates.state.status).toBe("unavailable");
});

test("on an unsigned Mac offers the newest release on the channel that carries an arm64 dmg", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases() });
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
});

test("on an unsigned Mac switching to nightly offers the newest nightly", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases() });
	const { updates } = controller({
		platform: "darwin",
		github: github.url,
		currentVersion: "1.3.0",
	});
	await updates.check();
	const onStable = updates.state.status;

	// Act
	await updates.setChannel("nightly");
	await updates.check();

	// Assert
	expect(onStable).toBe("idle");
	expect(updates.state).toMatchObject({
		status: "available",
		channel: "nightly",
		version: "1.3.1-nightly.20261020",
	});
});

test("on an unsigned Mac skips a draft release", async () => {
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

test("on an unsigned Mac a nightly running on stable is offered the older stable release", async () => {
	// Arrange
	github = await startFakeGitHub({ releases: releases() });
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

test("on an unsigned Mac a release page outside the releases page opens the releases page", async () => {
	// Arrange
	github = await startFakeGitHub({
		releases: [
			{
				tag: "v1.4.0",
				htmlUrl: "file:///Applications/Calculator.app",
				assets: asset("tz-ps-composer-1.4.0-mac-arm64.dmg"),
			},
		],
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

test("on an unsigned Mac an answer that is not JSON ends the check in an error", async () => {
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
