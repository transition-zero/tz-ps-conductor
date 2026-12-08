import { availableParallelism, homedir, totalmem } from "node:os";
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
	screen,
	session,
	shell,
	type WebContents,
	type WebPreferences,
} from "electron";
import electronUpdater from "electron-updater";
import { saveMovedConfigFile } from "./config-document.ts";
import { LogFile, updaterLogger } from "./desktop-log.ts";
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
import { type Notice, parseNotice, solvePath } from "./notifications.ts";
import { pathCache } from "./path-cache.ts";
import { portFile } from "./port-memory.ts";
import { Preferences } from "./preferences.ts";
import { ProductTips, readUserpilotToken } from "./product-tips.ts";
import { QuitSequence } from "./quitting.ts";
import { isUpdateChannel, UPDATE_CHANNELS } from "./release-channels.ts";
import { findPython, readSettings } from "./settings.ts";
import {
	type GurobiOptions,
	SettingsController,
} from "./settings-window/controller.ts";
import { isSettingsPage, SettingsWindow } from "./settings-window/window.ts";
import { isSignedBuild } from "./signed-build.ts";
import { statusPage } from "./status-page.ts";
import {
	BackendSupervisor,
	describeFailure,
	type ReadyBackend,
	RootInUseError,
} from "./supervisor.ts";
import {
	cannotInstallInPlace,
	countRunsInProgress,
	GITHUB_VARIABLE,
	type HeldUpdate,
	type InstallFailure,
	isRunInProgress,
	type UpdateChannel,
	UpdateController,
	type Updater,
	type UpdateState,
} from "./updates.ts";
import { USER_DATA_FOLDER } from "./user-data.ts";
import { Welcome } from "./welcome.ts";

const PRODUCT_NAME = "Conductor";
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const STABLE_AFTER_MS = 60_000;
// A cold storage root takes about 17 s to report listening.
const READY_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 15_000;
const PORT_FILE = "backend.json";
const LOGIN_PATH_FILE = "login-path.json";
const DEV_ICON = path.join(import.meta.dirname, "..", "build", "icon.png");
const DEV_DOCK_ICON = path.join(
	import.meta.dirname,
	"..",
	"build",
	"icon-mac.png",
);
// Pixels of title bar left on a display for the user to drag.
const GRAB_MARGIN = 100;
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
// it.
if (!app.commandLine.hasSwitch("user-data-dir")) {
	app.setPath("userData", path.join(app.getPath("appData"), USER_DATA_FOLDER));
}
if (app.requestSingleInstanceLock()) {
	run();
} else {
	app.quit();
}

function run(): void {
	const installation = {
		resourcesPath: process.resourcesPath,
		home: homedir(),
		platform: process.platform,
	};
	const settings = readSettings(process.env, {
		...installation,
		loginPath: pathCache(
			path.join(app.getPath("userData"), LOGIN_PATH_FILE),
			app.getVersion(),
		),
	});
	const desktopLog = new LogFile(() => settings.desktopLog);
	const log = (message: string) => {
		console.log(message);
		desktopLog.append("INFO", message);
	};
	const logError = (message: string) => {
		console.error(message);
		desktopLog.append("ERROR", message);
	};
	try {
		saveMovedConfigFile(process.env, homedir());
	} catch (error) {
		logError(`The config file was not saved: ${(error as Error).message}`);
	}
	const solversFolder = path.join(app.getPath("userData"), SOLVERS_FOLDER);
	sweepSolversAtStartUp(process.env, homedir(), solversFolder);
	let window: BrowserWindow | undefined;
	let backendOrigin: string | undefined;
	let backendUrl: string | undefined;
	let applyingSettings = false;
	let offeringLog = false;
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
	const updater = createUpdater(desktopLog);
	const downloadsByHand =
		process.platform === "darwin" && updater === undefined;
	let askedToMove = false;
	let readOnly: boolean | undefined;
	const readOnlyCopy = () => (readOnly ??= runsFromReadOnlyCopy());
	let movedPages: { page: BrowserWindow; url: URL }[] = [];
	// Status pages a quit replaced, and the status page each showed before.
	let statusPages: { page: BrowserWindow; url: string }[] = [];
	let quitPage = "";
	// Pages a called-off quit puts back once the backend is ready again.
	// Backend loads not yet committed: getURL() still answers the page before.
	const loadingBackend = new WeakMap<BrowserWindow, string>();
	let pendingPages: { page: BrowserWindow; url: URL }[] = [];
	const updates = new UpdateController({
		platform: process.platform,
		currentVersion: app.getVersion(),
		channel: preferences.updateChannel,
		updater,
		github,
		refusedVersions: preferences.refusedUpdates,
		canInstall: () => !readOnlyCopy(),
		runInProgress,
		openExternal: (url) => shell.openExternal(url),
		onState: (state) => void showUpdateState(state),
		onRefused: (version) => {
			preferences.refuseUpdate(version);
		},
		log,
		logError,
	});
	const quitting = new QuitSequence({
		hold: () => updates.hold(),
		checkInstall: () => updates.checkInstall(),
		release: () => {
			updates.release();
			buildMenu();
		},
		leavePages,
		showStatus,
		restorePages,
		stopBackend: async () => {
			pendingPages = [];
			backendOrigin = undefined;
			settingsController.dropPending();
			updates.dispose();
			await supervisor.close();
		},
		install: (restart) => updates.install(restart),
		showInstallFailed,
		showRunInProgress,
		askInstallAnyway,
		relaunch: () => app.relaunch(),
		exit: () => app.quit(),
		log,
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
				logError(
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
			applyingSettings = true;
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

	new Welcome({
		ipc: ipcMain,
		isMainWindow: (event) =>
			window !== undefined &&
			event.sender === window.webContents &&
			isBackend(event.senderFrame?.url ?? ""),
		controller: settingsController,
		preferences,
		home: homedir(),
		ask: showMessage,
		chooseFolder: (current) =>
			chooseOne({
				properties: ["openDirectory", "createDirectory"],
				defaultPath: current,
			}),
		chooseLicence: () => chooseOne({ properties: ["openFile"] }),
		sendProgress: (progress, licenceFile) =>
			window?.webContents.send(
				"welcome:gurobi-progress",
				progress,
				licenceFile,
			),
	});

	function showBackend({ url, pid }: ReadyBackend): void {
		log(`Backend ${pid} listening at ${url}`);
		backendOrigin = new URL(url).origin;
		backendUrl = url;
		applyingSettings = false;
		// A quit that is called off loads the pages itself.
		if (quitting.quitting) {
			return;
		}
		if (
			window !== undefined &&
			!pendingPages.some(({ page }) => page === window)
		) {
			loadBackend(window, url);
		}
		loadPendingPages(backendOrigin);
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
		desktopLog.append("ERROR", describeFailure(error));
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
		if (
			state.status === "available" &&
			!downloadsByHand &&
			!askedToMove &&
			readOnlyCopy()
		) {
			askedToMove = true;
			await offerMove();
			return;
		}
		const offer = downloadsByHand
			? state.status === "available"
			: state.status === "ready" && !readOnlyCopy();
		if (!offer || version === undefined || offered.has(version)) {
			return;
		}
		offered.add(version);
		if (!downloadsByHand) {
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
			detail: `This copy of Conductor is unsigned, so it cannot install updates. Download ${version} once and replace the app. Later versions install themselves.`,
			buttons: ["Open the download page", "Later"],
			defaultId: 0,
			cancelId: 1,
		});
		if (response === 0) {
			await updates.openDownload();
		}
	}

	async function offerMove(): Promise<void> {
		const response = await showMessage({
			type: "info",
			message: "Move Conductor to Applications?",
			detail:
				"Conductor is running from its disk image, where it cannot install updates.",
			buttons: ["Move to Applications", "Not Now"],
			defaultId: 0,
			cancelId: 1,
		});
		if (response !== 0) {
			return;
		}
		const running = await runInProgress().catch(() => undefined);
		if (running !== false) {
			askedToMove = false;
			await showMessage({
				type: "info",
				message: running
					? "A run is in progress"
					: "Conductor could not check for runs",
				detail:
					"Moving Conductor quits it, so it moves when no run is in progress. The next update asks again.",
				buttons: ["Close"],
			});
			return;
		}
		try {
			app.moveToApplicationsFolder({
				// Without this, Electron trashes a copy already in Applications, newer or not.
				conflictHandler: (conflict) =>
					conflict !== "exists" ||
					dialog.showMessageBoxSync({
						type: "warning",
						message: "Replace the Conductor in Applications?",
						detail:
							"Applications already has a copy of Conductor. Replacing it moves that copy to the Trash.",
						buttons: ["Replace", "Cancel"],
						defaultId: 1,
						cancelId: 1,
					}) === 0,
			});
		} catch (error) {
			const message = (error as Error).message;
			logError(`Conductor was not moved to Applications: ${message}`);
			// Electron's own words for a cancelled administrator prompt.
			if (message !== "User rejected the authorization request") {
				await showMessage({
					type: "warning",
					message: "Conductor was not moved to Applications",
					detail:
						"Drag Conductor into the Applications folder in Finder, then open it from there.",
					buttons: ["Close"],
				});
			}
		}
	}

	async function runInProgress(): Promise<boolean> {
		// The old backend can still be finishing a run while it stops.
		if (applyingSettings) {
			throw new Error("the backend is restarting to apply settings");
		}
		return (
			backendOrigin !== undefined && (await isRunInProgress(backendOrigin))
		);
	}

	async function showInstallFailed(
		{ version, downloadUrl }: HeldUpdate,
		failure: InstallFailure,
	): Promise<void> {
		const response = await showMessage({
			type: "warning",
			message: `Conductor ${version} did not install`,
			detail: {
				refused:
					"macOS refused the update. Download it from its release page, then replace the app. The log has the details.",
				"timed-out":
					"It did not finish in time. Conductor tries again when you next quit. The log has the details.",
				failed:
					"The update did not install. Conductor tries again when you next quit. The log has the details.",
			}[failure],
			buttons: ["Open the download page", "Open Logs", "Close"],
			defaultId: 0,
			cancelId: 2,
		});
		if (response === 0) {
			await shell.openExternal(downloadUrl);
		} else if (response === 1) {
			await shell.openPath(settings.logDirectory);
		}
	}

	async function showRunInProgress(version: string): Promise<void> {
		await showMessage({
			type: "info",
			message: "A run is in progress",
			detail: `Conductor ${version} installs when you quit with no run in progress.`,
			buttons: ["Close"],
		});
	}

	async function askInstallAnyway(version: string): Promise<boolean> {
		const response = await showMessage({
			type: "warning",
			message: "Conductor could not check for runs",
			detail: `Installing ${version} now stops any run in progress.`,
			buttons: ["Install anyway", "Cancel"],
			defaultId: 1,
			cancelId: 1,
		});
		return response === 0;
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

	async function chooseOne(
		options: Electron.OpenDialogOptions,
	): Promise<string | undefined> {
		const { canceled, filePaths } =
			window === undefined
				? await dialog.showOpenDialog(options)
				: await dialog.showOpenDialog(window, options);
		return canceled ? undefined : filePaths[0];
	}

	async function checkFromMenu(): Promise<void> {
		const offeredBefore = offered.size;
		const askedToMoveBefore = askedToMove;
		await updates.check();
		const { status, version, downloadUrl, releasesUrl } = updates.state;
		// The check itself asked to move the app, which says why it cannot install.
		if (askedToMove !== askedToMoveBefore) {
			return;
		}
		if (status === "available" && downloadsByHand && version !== undefined) {
			// The check itself offered a release it had not offered before.
			if (offered.size === offeredBefore) {
				await offerDownload(version);
			}
		} else if (updates.needsMove) {
			await offerMove();
		} else if (
			status === "error" &&
			version !== undefined &&
			preferences.refusedUpdates.includes(version) &&
			downloadUrl !== undefined
		) {
			await showInstallFailed({ version, downloadUrl }, "refused");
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
					status === "unavailable"
						? "This build cannot update itself. New versions are on the releases page."
						: "New versions are on the releases page.",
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
		if (updates.state.status !== "ready" || readOnlyCopy()) {
			return;
		}
		// The quit counts the runs itself, so closing the last window meanwhile cannot
		// start a quit without the restart.
		if (quitting.restartAfterQuit()) {
			app.quit();
		}
	}

	async function chooseChannel(channel: UpdateChannel): Promise<void> {
		if (await updates.setChannel(channel)) {
			preferences.updateChannel = channel;
			await updates.check();
		} else {
			buildMenu();
		}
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
		if (status === "ready" && !readOnlyCopy()) {
			updateItems.push({
				label: `Restart to Install ${version}`,
				enabled: !quitting.quitting,
				click: () => void restartToInstall(),
			});
		}
		if (status === "available" && downloadsByHand) {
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
			click: () => {
				// A window opened during the quit would stop Squirrel.Mac's relaunch.
				if (!quitting.quitting) {
					settingsWindow.open();
				}
			},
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

	// Held until it is clicked or closed: one the garbage collector takes no longer hears
	// its click.
	const notices = new Set<Notification>();

	function showNotice(value: unknown): void {
		const notice = parseNotice(value);
		if (notice === undefined || !Notification.isSupported()) {
			return;
		}
		const { title, body, run } = notice;
		const shown = new Notification({
			title,
			subtitle: run.project,
			// Electron shows a subtitle on macOS alone; #3103 leaves the project out on Windows only.
			body: process.platform === "linux" ? `${run.project} · ${body}` : body,
		});
		shown.on("click", () => {
			notices.delete(shown);
			openRun(run);
		});
		shown.on("close", ({ reason }) => {
			// A Windows toast that times out moves to Action Center, where it can still be clicked.
			// shortcut: held until clicked or quit, one per solve; cap it if that ever grows.
			if (!(process.platform === "win32" && reason === "timedOut")) {
				notices.delete(shown);
			}
		});
		shown.on("failed", () => notices.delete(shown));
		notices.add(shown);
		shown.show();
	}

	function openRun(run: Notice["run"]): void {
		showWindow();
		app.focus({ steal: true });
		if (window === undefined) {
			return;
		}
		const path = solvePath(run);
		if (backendOrigin === undefined) {
			// Loaded on the next backend's origin once it is ready.
			pendingPages = [
				...pendingPages.filter(({ page }) => page !== window),
				{ page: window, url: new URL(path, "http://pending") },
			];
		} else if (
			!loadingBackend.has(window) &&
			isBackend(window.webContents.getURL())
		) {
			// The page's router opens it: a reload would drop in-memory state such as chosen imports.
			window.webContents.send("notifications:open", run);
		} else {
			loadBackend(window, `${backendOrigin}${path}`);
		}
	}

	function handleBridge(): void {
		ipcMain.handle("notifications:show", fromBackend(showNotice));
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

	async function leavePages(message: string): Promise<boolean> {
		movedPages = [];
		statusPages = [];
		quitPage = statusPage(message, "quit");
		// First, as they cannot keep themselves and may commit while another page decides.
		for (const page of BrowserWindow.getAllWindows()) {
			const target = page.isDestroyed() ? undefined : loadingBackend.get(page);
			// One that has committed its backend page is asked below, as it can keep itself.
			// A new window has committed nothing yet: its status page was cancelled.
			const committed = target === undefined ? "" : page.webContents.getURL();
			if (
				target !== undefined &&
				(committed === "" || committed.startsWith("data:"))
			) {
				page.webContents.stop();
				void page.loadURL(statusPage(message, "quit")).catch(() => {});
				movedPages.push({ page, url: new URL(target) });
			}
		}
		for (const page of BrowserWindow.getAllWindows()) {
			const url = page.isDestroyed() ? "" : page.webContents.getURL();
			if (
				url.startsWith("data:") &&
				!movedPages.some((moved) => moved.page === page)
			) {
				statusPages.push({ page, url });
				void page.loadURL(quitPage).catch(() => {});
			}
		}
		// Not by origin: a backend restart can move to a new port, and a page on the old
		// one can still keep itself.
		const pages = BrowserWindow.getAllWindows().filter((shown) => {
			const url = shown.isDestroyed() ? "" : shown.webContents.getURL();
			return (
				!movedPages.some(({ page }) => page === shown) &&
				url !== "" &&
				!url.startsWith("data:") &&
				!isSettingsPage(url)
			);
		});
		for (const page of pages) {
			if (page.isDestroyed()) {
				continue;
			}
			const contents = page.webContents;
			// A crash or settings apply during an earlier page's wait can have moved it.
			const current = contents.getURL();
			if (current === "" || current.startsWith("data:")) {
				continue;
			}
			const url = new URL(current);
			let kept = false;
			const keep = () => {
				kept = true;
			};
			contents.once("will-prevent-unload", keep);
			// A page that keeps itself rejects this with ERR_ABORTED.
			await page.loadURL(statusPage(message, "quit")).catch(() => {});
			if (!contents.isDestroyed()) {
				contents.off("will-prevent-unload", keep);
			}
			if (kept) {
				return false;
			}
			movedPages.push({ page, url });
		}
		return true;
	}

	function showStatus(message: string): void {
		quitPage = statusPage(message, "quit");
		for (const { page } of [...movedPages, ...statusPages]) {
			if (!page.isDestroyed()) {
				void page.loadURL(quitPage).catch(() => {});
			}
		}
	}

	function restorePages(): void {
		for (const { page, url } of statusPages) {
			// One a crash or settings apply has moved on since is left where it is.
			if (!page.isDestroyed() && page.webContents.getURL() === quitPage) {
				void page.loadURL(url).catch(() => {});
			}
		}
		statusPages = [];
		// Not goBack(): a backend crash or restart during the quit navigates the pages too.
		pendingPages = [
			...pendingPages.filter(
				({ page }) => !movedPages.some((moved) => moved.page === page),
			),
			...movedPages,
		];
		movedPages = [];
		if (backendOrigin !== undefined) {
			// The backend may have become ready during the quit, which left this page alone.
			if (
				window !== undefined &&
				backendUrl !== undefined &&
				!pendingPages.some(({ page }) => page === window) &&
				window.webContents.getURL().startsWith("data:")
			) {
				loadBackend(window, backendUrl);
			}
			loadPendingPages(backendOrigin);
		}
		if (window === undefined) {
			showWindow();
		}
	}

	function showWindow(): void {
		// Electron destroys a closing window before its `closed` handler clears `window`.
		if (window === undefined || window.isDestroyed()) {
			if (quitting.quitting) {
				return;
			}
			window = createWindow();
			if (backendOrigin !== undefined && backendUrl !== undefined) {
				loadBackend(window, backendUrl);
			}
		}
		if (window.isMinimized()) {
			window.restore();
		}
		window.show();
		window.focus();
	}

	/** Each page waits until its load succeeds, so a backend restart meanwhile loads it
	 * again at the next ready. */
	function loadPendingPages(origin: string): void {
		pendingPages = pendingPages.filter(({ page }) => !page.isDestroyed());
		for (const pending of pendingPages) {
			const { page, url } = pending;
			loadBackend(
				page,
				`${origin}${url.pathname}${url.search}${url.hash}`,
				() => {
					pendingPages = pendingPages.filter((waiting) => waiting !== pending);
				},
			);
		}
	}

	function loadBackend(
		page: BrowserWindow,
		url: string,
		loaded: () => void = () => {},
	): void {
		loadingBackend.set(page, url);
		void page
			.loadURL(url)
			.then(loaded, () => {})
			.finally(() => {
				if (loadingBackend.get(page) === url) {
					loadingBackend.delete(page);
				}
			});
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
		const saved = preferences.mainWindow;
		// The title bar must be on a display, else it cannot be dragged back: e.g. on a monitor
		// since unplugged; macOS moves it back, Windows does not.
		const onScreen = screen
			.getAllDisplays()
			.some(
				({ bounds, workArea: area }) =>
					saved !== undefined &&
					saved.x + GRAB_MARGIN < area.x + area.width &&
					area.x + GRAB_MARGIN < saved.x + saved.width &&
					bounds.y <= saved.y &&
					saved.y < area.y + area.height - GRAB_MARGIN,
			);
		const created = new BrowserWindow({
			title: PRODUCT_NAME,
			...(onScreen ? saved : { width: 1440, height: 900 }),
			minWidth: 960,
			minHeight: 600,
			...(app.isPackaged ? {} : { icon: DEV_ICON }),
			webPreferences,
		});
		void created.loadURL(statusPage("Starting Conductor…"));
		created.on("close", () => {
			try {
				preferences.mainWindow = created.getNormalBounds();
			} catch (error) {
				logError(
					`The window's bounds were not saved: ${(error as Error).message}`,
				);
			}
		});
		created.on("closed", () => {
			if (window === created) {
				window = undefined;
			}
		});
		return created;
	}

	app.on("web-contents-created", (_event, contents) => keepToBackend(contents));

	app.on("window-all-closed", () => {
		if (!quitting.quitting) {
			app.quit();
		}
	});

	app.on("before-quit", (event) => {
		if (!quitting.beforeQuit()) {
			event.preventDefault();
			buildMenu();
		}
	});

	void app.whenReady().then(() => {
		// Windows shows a toast only under the AppUserModelId of the installer's shortcut.
		if (process.platform === "win32" && app.isPackaged) {
			app.setAppUserModelId("org.transitionzero.conductor");
		}
		if (!app.isPackaged) {
			app.dock?.setIcon(DEV_DOCK_ICON);
		}
		session.defaultSession.webRequest.onBeforeRequest((details, callback) =>
			callback({ cancel: !productTips.allows(details.url) }),
		);
		handleBridge();
		buildMenu();
		window = createWindow();
		app.on("second-instance", () => showWindow());
		app.on("activate", () => {
			if (window === undefined) {
				showWindow();
			}
		});
		supervisor.start();
		// Unpackaged, the app is a developer's checkout, with nothing to update to.
		if (app.isPackaged || github !== undefined) {
			updates.start();
		}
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

/** Squirrel.Mac installs only an update signed as the running app is, so a Mac build
 * the release workflows did not sign downloads by hand. A Linux build that is not an
 * AppImage has nothing to replace. */
function createUpdater(log: LogFile): Updater | undefined {
	const updater =
		process.platform === "darwin" && isSignedBuild(app.getAppPath())
			? new electronUpdater.MacUpdater()
			: process.platform === "win32" && app.isPackaged
				? new electronUpdater.NsisUpdater()
				: process.platform === "linux" && process.env.APPIMAGE
					? new electronUpdater.AppImageUpdater()
					: undefined;
	if (updater !== undefined) {
		updater.logger = updaterLogger(log);
	}
	return updater;
}

function runsFromReadOnlyCopy(): boolean {
	if (process.platform !== "darwin" || app.isInApplicationsFolder()) {
		return false;
	}
	// app.asar is in Conductor.app/Contents/Resources.
	return cannotInstallInPlace(path.resolve(app.getAppPath(), "..", "..", ".."));
}
