import { rmSync } from "node:fs";
import { availableParallelism, homedir, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	app,
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	Menu,
	type MenuItemConstructorOptions,
	Notification,
	session,
	shell,
	type WebContents,
	type WebPreferences,
} from "electron";
import electronUpdater from "electron-updater";
import {
	DEFAULT_ROOT,
	expandHome,
	FORMER_DEFAULT_ROOT,
	saveMovedConfigFile,
} from "./config-document.ts";
import {
	findGurobiPin,
	GUROBI_STAND_IN_VARIABLE,
	installGurobi,
	isGurobiOffered,
	removeGurobiFolder,
	SOLVERS_FOLDER,
	sweepSolversAtStartUp,
} from "./gurobi.ts";
import { isMcpServed } from "./mcp.ts";
import { pathCache } from "./path-cache.ts";
import { portFile } from "./port-memory.ts";
import { Preferences } from "./preferences.ts";
import { ProductTips, readUserpilotToken } from "./product-tips.ts";
import { isUpdateChannel, UPDATE_CHANNELS } from "./release-channels.ts";
import { migrateDefaultRoot, type RootMigration } from "./root-move.ts";
import { findBackendProgram, findPython, readSettings } from "./settings.ts";
import {
	type GurobiOptions,
	SettingsController,
} from "./settings-window/controller.ts";
import { isSettingsPage, SettingsWindow } from "./settings-window/window.ts";
import {
	BackendSupervisor,
	type ReadyBackend,
	RootInUseError,
} from "./supervisor.ts";
import {
	countRunsInProgress,
	GITHUB_VARIABLE,
	isRunInProgress,
	readGhToken,
	type UpdateChannel,
	UpdateController,
	type Updater,
	type UpdateState,
} from "./updates.ts";
import {
	copyOldUserData,
	OLD_USER_DATA_FOLDER,
	skipOldUserData,
	throwawayUserData,
	USER_DATA_FOLDER,
	type UserDataCopy,
} from "./user-data.ts";

const PRODUCT_NAME = "Conductor";
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const STABLE_AFTER_MS = 60_000;
// A cold storage root takes about 17 s to report listening.
const READY_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 15_000;
const PORT_FILE = "backend.json";
const LOGIN_PATH_FILE = "login-path.json";
const MIGRATE_ROOT_LOG_FILE = "migrate-root.log";
const DEV_ICON = path.join(import.meta.dirname, "..", "build", "icon.png");
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const CHANNEL_NAMES: Record<UpdateChannel, string> = {
	stable: "Stable",
	rc: "Release Candidate",
	beta: "Beta",
	nightly: "Nightly",
};

const webPreferences: WebPreferences = {
	preload: path.join(import.meta.dirname, "preload.cjs"),
	contextIsolation: true,
	nodeIntegration: false,
	sandbox: true,
};

// A --user-data-dir, as the tests give, names the folder instead; pinning would override
// it. The old folder is then its sibling.
if (!app.commandLine.hasSwitch("user-data-dir")) {
	app.setPath("userData", path.join(app.getPath("appData"), USER_DATA_FOLDER));
}
const userData = app.getPath("userData");
const oldUserData = path.join(path.dirname(userData), OLD_USER_DATA_FOLDER);
let copy: UserDataCopy | Error;
try {
	// Electron emits `ready` only once this top-level await settles.
	copy = await copyOldUserData(userData);
} catch (error) {
	copy = error as Error;
}
if (copy === "old-app-running") {
	stopBeforeStart(
		`Quit ${OLD_USER_DATA_FOLDER}, then open ${PRODUCT_NAME} again`,
	);
} else if (copy instanceof Error) {
	// The next launch tries again, unless the user starts without the old settings.
	stopBeforeStart(
		`${PRODUCT_NAME} could not copy the settings in ${oldUserData}`,
		copy.message,
		() => skipOldUserData(userData),
	);
} else if (app.requestSingleInstanceLock()) {
	if (copy === "copied") {
		console.log(`Copied the settings of ${OLD_USER_DATA_FOLDER}`);
	}
	run();
} else {
	app.quit();
}

/** Chromium writes its profile into userData once ready, and a folder that is not empty
 * would never be copied into, so this launch writes to a throwaway folder. `startFresh`,
 * when given, is offered as a choice, and the app relaunches after it. Windows may keep
 * the folder at quit; the next stopped launch removes it. */
function stopBeforeStart(
	message: string,
	detail?: string,
	startFresh?: () => void,
): void {
	const throwaway = throwawayUserData(tmpdir());
	app.setPath("userData", throwaway);
	app.on("quit", () => {
		try {
			rmSync(throwaway, { recursive: true, force: true });
		} catch {}
	});
	void app.whenReady().then(async () => {
		console.error(detail === undefined ? message : `${message}: ${detail}`);
		const { response } = await dialog.showMessageBox({
			type: "warning",
			message,
			detail,
			buttons:
				startFresh === undefined
					? ["Quit"]
					: ["Quit", "Start without the old settings"],
			defaultId: 0,
			cancelId: 0,
		});
		if (response === 1 && startFresh !== undefined) {
			try {
				startFresh();
				app.relaunch();
			} catch (error) {
				await dialog.showMessageBox({
					type: "error",
					message: `${PRODUCT_NAME} could not start without the old settings`,
					detail: `Make sure ${userData} can be written, for example by freeing disk space, then open ${PRODUCT_NAME} again. Keep ${oldUserData}: it still holds the old settings.\n\n${(error as Error).message}`,
					buttons: ["Quit"],
				});
			}
		}
		app.quit();
	});
}

function run(): void {
	const installation = {
		resourcesPath: process.resourcesPath,
		home: homedir(),
		platform: process.platform,
	};
	// Reads no config until a backend launch, so it can come before the move.
	const settings = readSettings(process.env, {
		...installation,
		loginPath: pathCache(
			path.join(app.getPath("userData"), LOGIN_PATH_FILE),
			app.getVersion(),
		),
	});
	const migration = migrateDefaultRoot(
		findBackendProgram(process.env, installation),
		settings.env,
		installation.home,
		path.join(app.getPath("userData"), MIGRATE_ROOT_LOG_FILE),
	);
	if ("detail" in migration) {
		// Starting now would make an empty storage folder beside the old one.
		refuseStart(migration);
		return;
	}
	try {
		saveMovedConfigFile(process.env, homedir());
	} catch (error) {
		console.error(`The config file was not saved: ${(error as Error).message}`);
	}
	const solversFolder = path.join(app.getPath("userData"), SOLVERS_FOLDER);
	sweepSolversAtStartUp(process.env, homedir(), solversFolder);
	let window: BrowserWindow | undefined;
	let backendOrigin: string | undefined;
	let offeringLog = false;
	let stopped = false;
	let stopping = false;
	let restartAfterInstall = false;
	const offered = new Set<string>();
	const github = process.env[GITHUB_VARIABLE] || undefined;
	const preferences = new Preferences(
		path.join(app.getPath("userData"), "preferences.json"),
		app.getVersion(),
	);
	const productTips = new ProductTips(
		readUserpilotToken(app.getAppPath()),
		preferences,
		(token) => {
			// Userpilot cannot be unloaded from a page, so turning it off reloads the page.
			if (token === undefined) {
				window?.webContents.reload();
			} else {
				window?.webContents.send("product-tips:token", token);
			}
		},
	);
	let showingNotice = false;
	const updater = createUpdater();
	const updates = new UpdateController({
		platform: process.platform,
		currentVersion: app.getVersion(),
		channel: preferences.updateChannel,
		updater,
		github,
		readToken: () => readGhToken(settings.env),
		runInProgress: async () =>
			backendOrigin !== undefined && (await isRunInProgress(backendOrigin)),
		openExternal: (url) => shell.openExternal(url),
		onState: (state) => void showUpdateState(state),
		log: (message) => console.log(message),
	});

	const supervisor = new BackendSupervisor(settings.backend, {
		backoffMs: BACKOFF_MS,
		stableAfterMs: STABLE_AFTER_MS,
		readyTimeoutMs: READY_TIMEOUT_MS,
		stopTimeoutMs: STOP_TIMEOUT_MS,
		ports: portFile(path.join(app.getPath("userData"), PORT_FILE)),
		output: (stream, text) => process[stream].write(text),
		listener: {
			ready: (backend) => showBackend(backend),
			crashed: (exit, restartInMs) => {
				console.error(
					`Backend stopped (code ${exit.code}, signal ${exit.signal}); restarting in ${restartInMs} ms`,
				);
				backendOrigin = undefined;
				void window?.loadURL(statusPage("Conductor stopped. Restarting…"));
				void offerLog();
			},
			failed: (error) => void failed(error),
		},
	});

	const settingsController = new SettingsController({
		env: process.env,
		home: homedir(),
		platform: process.platform,
		machine: { cpus: availableParallelism(), memoryBytes: totalmem() },
		backend: supervisor,
		countRuns: async () =>
			backendOrigin === undefined
				? undefined
				: await countRunsInProgress(backendOrigin),
		offersGurobi: async () =>
			backendOrigin === undefined
				? undefined
				: await isGurobiOffered(backendOrigin),
		isGitInstalled: () => settings.isGitInstalled(),
		backendOrigin: () => backendOrigin,
		servesMcp: async () =>
			backendOrigin === undefined
				? undefined
				: await isMcpServed(backendOrigin),
		gurobi: gurobiOptions(installation, solversFolder),
		onApplying: () => {
			backendOrigin = undefined;
			void window?.loadURL(statusPage("Applying settings…"));
		},
		onPending: (pending, result) => {
			const shown = settingsWindow.showPending(pending, result);
			if (!shown && result !== undefined && "message" in result) {
				void dialog.showMessageBox({
					type: "warning",
					message: "Conductor could not apply the settings",
					detail: result.message,
				});
			}
		},
	});
	const settingsWindow = new SettingsWindow(
		settingsController,
		productTips,
		() => settings.logDirectory,
		app.isPackaged ? undefined : DEV_ICON,
	);

	function showBackend({ url, pid }: ReadyBackend): void {
		console.log(`Backend ${pid} listening at ${url}`);
		backendOrigin = new URL(url).origin;
		void window?.loadURL(url);
		void showProductTipsNotice();
	}

	async function showProductTipsNotice(): Promise<void> {
		if (showingNotice || !productTips.needsNotice) {
			return;
		}
		showingNotice = true;
		const response = await showMessage({
			type: "info",
			message: "Conductor shows product tips and surveys",
			detail:
				"It uses Userpilot to show tips, checklists and short surveys. Userpilot receives an anonymous id for this install, which kind of page you are on, which actions you take, such as saving a version or starting a run, with counts, the framework and the kind of component, and what you do in its tips and surveys. It receives no project, network or file names, and none of your model data.\n\nTo turn this off, open Settings, then Diagnostics.",
			buttons: ["OK", "Turn Off"],
			defaultId: 0,
			cancelId: 0,
		});
		showingNotice = false;
		productTips.dismissNotice(response === 1);
	}

	async function offerLog(): Promise<void> {
		if (offeringLog || window === undefined) {
			return;
		}
		offeringLog = true;
		const { response } = await dialog.showMessageBox(window, {
			type: "warning",
			message: "Conductor stopped unexpectedly",
			detail: "It is restarting. The log may say why it stopped.",
			buttons: ["Open the log folder", "Close"],
			defaultId: 1,
			cancelId: 1,
		});
		offeringLog = false;
		if (response === 0) {
			await shell.openPath(settings.logDirectory);
		}
	}

	async function failed(error: Error): Promise<void> {
		console.error(error.message);
		const rootInUse = error instanceof RootInUseError;
		const options = {
			type: "error" as const,
			message: rootInUse
				? "Conductor is already running"
				: "Conductor could not start",
			detail: rootInUse
				? `${error.message}.\n\nClose the other Conductor, then open this one again.`
				: error.message,
			buttons: rootInUse ? ["Quit"] : ["Open the log folder", "Quit"],
			defaultId: 0,
			cancelId: rootInUse ? 0 : 1,
		};
		const { response } =
			window === undefined
				? await dialog.showMessageBox(options)
				: await dialog.showMessageBox(window, options);
		if (!rootInUse && response === 0) {
			await shell.openPath(settings.logDirectory);
		}
		app.quit();
	}

	async function showUpdateState(state: UpdateState): Promise<void> {
		for (const shown of BrowserWindow.getAllWindows()) {
			shown.webContents.send("updates:state", state);
		}
		buildMenu();
		const version = state.version;
		const offer =
			process.platform === "darwin"
				? state.status === "available"
				: state.status === "ready";
		if (!offer || version === undefined || offered.has(version)) {
			return;
		}
		offered.add(version);
		if (process.platform !== "darwin") {
			if (Notification.isSupported()) {
				new Notification({
					title: `Conductor ${version} is ready`,
					body: "It installs when you quit Conductor.",
				}).show();
			}
			return;
		}
		await offerDownload(version);
	}

	async function offerDownload(version: string): Promise<void> {
		const response = await showMessage({
			type: "info",
			message: `Conductor ${version} is available`,
			detail:
				"This Mac cannot install it in place. Download it from its release page, then replace the app.",
			buttons: ["Open the download page", "Later"],
			defaultId: 0,
			cancelId: 1,
		});
		if (response === 0) {
			await updates.openDownload();
		}
	}

	async function showMessage(
		options: Electron.MessageBoxOptions,
	): Promise<number> {
		const { response } =
			window === undefined
				? await dialog.showMessageBox(options)
				: await dialog.showMessageBox(window, options);
		return response;
	}

	async function checkFromMenu(): Promise<void> {
		const offeredBefore = offered.size;
		await updates.check();
		const { status, version, releasesUrl } = updates.state;
		if (
			status === "available" &&
			process.platform === "darwin" &&
			version !== undefined
		) {
			// The check itself offered a release it had not offered before.
			if (offered.size === offeredBefore) {
				await offerDownload(version);
			}
		} else if (status === "ready") {
			const response = await showMessage({
				type: "info",
				message: `Conductor ${version} is ready`,
				detail: "It installs when you quit Conductor, or now if you restart.",
				buttons: ["Restart to install", "Later"],
				defaultId: 0,
				cancelId: 1,
			});
			if (response === 0) {
				await restartToInstall();
			}
		} else if (status === "unavailable" || status === "error") {
			const response = await showMessage({
				type: "warning",
				message:
					status === "unavailable"
						? "Conductor cannot check for updates"
						: "The update check failed",
				detail:
					status !== "unavailable"
						? "New versions are on the releases page."
						: updater === undefined && process.platform !== "darwin"
							? "This build cannot update itself. New versions are on the releases page."
							: "While the repository is private, updates need the GitHub CLI, gh, logged in with `gh auth login`. New versions are on the releases page.",
				buttons: ["Open the releases page", "Close"],
				defaultId: 0,
				cancelId: 1,
			});
			if (response === 0) {
				await shell.openExternal(releasesUrl);
			}
		} else if (status === "idle") {
			await showMessage({
				type: "info",
				message: "Conductor is up to date",
				detail: `${app.getVersion()} is the newest ${CHANNEL_NAMES[updates.state.channel].toLowerCase()} version.`,
				buttons: ["Close"],
			});
		} else if (status === "available" || status === "downloading") {
			await showMessage({
				type: "info",
				message: `Conductor ${version} is downloading`,
				detail:
					"It installs when you quit Conductor once the download is done.",
				buttons: ["Close"],
			});
		}
	}

	async function restartToInstall(): Promise<void> {
		if (updates.state.status !== "ready") {
			return;
		}
		if (!(await updates.shouldInstallOnQuit())) {
			await showMessage({
				type: "info",
				message: "A run is in progress",
				detail: `Conductor ${updates.state.version} installs when you quit with no run in progress.`,
				buttons: ["Close"],
			});
			return;
		}
		restartAfterInstall = true;
		app.quit();
	}

	async function chooseChannel(channel: UpdateChannel): Promise<void> {
		preferences.updateChannel = channel;
		await updates.setChannel(channel);
	}

	function buildMenu(): void {
		const { status, version, channel, releasesUrl } = updates.state;
		const updateItems: MenuItemConstructorOptions[] = [
			{
				id: "check-for-updates",
				label: "Check for Updates…",
				click: () => void checkFromMenu(),
			},
		];
		if (status === "ready") {
			updateItems.push({
				label: `Restart to Install ${version}`,
				click: () => void restartToInstall(),
			});
		}
		if (status === "available" && process.platform === "darwin") {
			updateItems.push({
				label: `Download ${version}…`,
				click: () => void updates.openDownload(),
			});
		}
		updateItems.push(
			{
				label: "Update Channel",
				submenu: UPDATE_CHANNELS.map((choice) => ({
					label: CHANNEL_NAMES[choice],
					type: "radio" as const,
					checked: channel === choice,
					click: () => void chooseChannel(choice),
				})),
			},
			{ type: "separator" },
			{
				id: "releases-page",
				label: "Releases Page",
				click: () => void shell.openExternal(releasesUrl),
			},
			{
				id: "open-logs",
				label: "Open Logs",
				click: () => void shell.openPath(settings.logDirectory),
			},
		);
		const settingsItem: MenuItemConstructorOptions = {
			id: "settings",
			label: "Settings…",
			accelerator: "CmdOrCtrl+,",
			click: () => settingsWindow.open(),
		};
		// The roles appMenu and fileMenu take no extra item, so both are written out.
		const appAndFileMenus: MenuItemConstructorOptions[] =
			process.platform === "darwin"
				? [
						{
							label: app.name,
							submenu: [
								{ role: "about" },
								{ type: "separator" },
								settingsItem,
								{ type: "separator" },
								{ role: "services" },
								{ type: "separator" },
								{ role: "hide" },
								{ role: "hideOthers" },
								{ role: "unhide" },
								{ type: "separator" },
								{ role: "quit" },
							],
						},
						{ role: "fileMenu" },
					]
				: [
						{
							label: "File",
							submenu: [settingsItem, { type: "separator" }, { role: "quit" }],
						},
					];
		Menu.setApplicationMenu(
			Menu.buildFromTemplate([
				...appAndFileMenus,
				{ role: "editMenu" },
				{ role: "viewMenu" },
				{ role: "windowMenu" },
				{ role: "help", submenu: updateItems },
			]),
		);
	}

	function fromBackend<T>(
		handler: (...args: unknown[]) => T,
	): (event: IpcMainInvokeEvent, ...args: unknown[]) => T {
		return (event, ...args) => {
			if (!isBackend(event.senderFrame?.url ?? "")) {
				throw new Error(
					"Only Conductor's own pages may use the desktop bridge",
				);
			}
			return handler(...args);
		};
	}

	function handleBridge(): void {
		ipcMain.handle(
			"product-tips:token",
			fromBackend(() => productTips.token),
		);
		ipcMain.handle(
			"product-tips:stop",
			fromBackend(() => productTips.stop()),
		);
		ipcMain.handle(
			"updates:get-state",
			fromBackend(() => updates.state),
		);
		ipcMain.handle(
			"updates:check",
			fromBackend(() => updates.check()),
		);
		ipcMain.handle(
			"updates:set-channel",
			fromBackend((channel) =>
				isUpdateChannel(channel)
					? chooseChannel(channel)
					: Promise.reject(new Error(`No update channel ${String(channel)}`)),
			),
		);
		ipcMain.handle(
			"updates:restart-to-install",
			fromBackend(() => restartToInstall()),
		);
		ipcMain.handle(
			"updates:open-download",
			fromBackend(() => updates.openDownload()),
		);
	}

	async function quit(): Promise<void> {
		let install = false;
		settingsController.dropPending();
		try {
			install = await updates.shouldInstallOnQuit();
		} finally {
			updates.dispose();
			await supervisor.close();
			stopped = true;
			if (install) {
				updates.install(restartAfterInstall);
			}
			app.quit();
		}
	}

	function isBackend(url: string): boolean {
		try {
			return (
				backendOrigin !== undefined && new URL(url).origin === backendOrigin
			);
		} catch {
			return false;
		}
	}

	function openExternally(url: string): void {
		try {
			if (EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) {
				void shell.openExternal(url);
			}
		} catch {}
	}

	function keepToBackend(contents: WebContents): void {
		contents.on("will-navigate", (event, url) => {
			if (!isBackend(url) && !isSettingsPage(url)) {
				event.preventDefault();
				openExternally(url);
			}
		});
		contents.setWindowOpenHandler(({ url }) => {
			if (isBackend(url)) {
				return {
					action: "allow",
					overrideBrowserWindowOptions: { webPreferences },
				};
			}
			openExternally(url);
			return { action: "deny" };
		});
	}

	function createWindow(): BrowserWindow {
		const created = new BrowserWindow({
			title: PRODUCT_NAME,
			width: 1440,
			height: 900,
			minWidth: 960,
			minHeight: 600,
			...(app.isPackaged ? {} : { icon: DEV_ICON }),
			webPreferences,
		});
		void created.loadURL(statusPage("Starting Conductor…"));
		created.on("closed", () => {
			window = undefined;
		});
		return created;
	}

	app.on("web-contents-created", (_event, contents) => keepToBackend(contents));

	app.on("second-instance", () => {
		if (window === undefined) {
			return;
		}
		if (window.isMinimized()) {
			window.restore();
		}
		window.show();
		window.focus();
	});

	app.on("window-all-closed", () => app.quit());

	app.on("before-quit", (event) => {
		if (stopped) {
			return;
		}
		event.preventDefault();
		if (stopping) {
			return;
		}
		stopping = true;
		void quit();
	});

	void app.whenReady().then(() => {
		if (!app.isPackaged) {
			app.dock?.setIcon(DEV_ICON);
		}
		session.defaultSession.webRequest.onBeforeRequest((details, callback) =>
			callback({ cancel: !productTips.allows(details.url) }),
		);
		handleBridge();
		buildMenu();
		window = createWindow();
		supervisor.start();
		// Unpackaged, the app is a developer's checkout, with nothing to update to.
		if (app.isPackaged || github !== undefined) {
			updates.start();
		}
	});
}

function refuseStart(
	migration: Extract<RootMigration, { readonly detail: string }>,
): void {
	const old = expandHome(FORMER_DEFAULT_ROOT, homedir());
	const fresh = expandHome(DEFAULT_ROOT, homedir());
	const { message, remedy } = {
		"in-use": {
			message: "Conductor is already running",
			remedy: `Another Conductor is using ${old}, so it could not be moved to ${fresh}. Close the other Conductor, then open this one again.`,
		},
		"config-error": {
			message: "Conductor could not read its settings",
			remedy: `The storage folder may already have moved from ${old} to ${fresh}. Fix the settings file there, then open Conductor again.`,
		},
		failed: {
			message: `Conductor could not move ${old}`,
			remedy: `The folder is still where it was. Fix the cause, then open Conductor again, which moves it to ${fresh}.`,
		},
	}[migration.outcome];
	const detail = `${migration.detail}\n\n${remedy}\n\nWhat the move printed is in ${migration.log}.`;
	console.error(`${message}: ${detail}`);
	void app.whenReady().then(async () => {
		await dialog.showMessageBox({
			type: "error",
			message,
			detail,
			buttons: ["Quit"],
			defaultId: 0,
			cancelId: 0,
		});
		app.quit();
	});
}

function gurobiOptions(
	installation: { resourcesPath: string; platform: NodeJS.Platform },
	solversFolder: string,
): GurobiOptions {
	// Not in a release, unless CI is set: the stand-in skips the hash check. CI runs the
	// tests on a packaged build.
	const standIn =
		app.isPackaged && !process.env.CI
			? undefined
			: process.env[GUROBI_STAND_IN_VARIABLE] || undefined;
	return {
		pin: findGurobiPin(process.platform, process.arch),
		python:
			standIn === undefined
				? findPython(installation.resourcesPath, installation.platform)
				: process.execPath,
		solversFolder,
		install:
			standIn === undefined
				? installGurobi
				: async (options) =>
						(await import(pathToFileURL(standIn).href)).install(options),
		remove: removeGurobiFolder,
	};
}

/** In place on Windows and in an AppImage. electron-updater's MacUpdater needs a signed
 * app, and a Linux build that is not an AppImage has nothing to replace. */
function createUpdater(): Updater | undefined {
	if (process.platform === "win32" && app.isPackaged) {
		return new electronUpdater.NsisUpdater();
	}
	if (process.platform === "linux" && process.env.APPIMAGE) {
		return new electronUpdater.AppImageUpdater();
	}
	return undefined;
}

function statusPage(message: string): string {
	const html = `<!doctype html><html><head><meta charset="utf-8"><title>${PRODUCT_NAME}</title><style>:root{color-scheme:light dark;font-family:system-ui,sans-serif}body{display:grid;place-items:center;height:100vh;margin:0}</style></head><body><p role="status">${message}</p></body></html>`;
	return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
