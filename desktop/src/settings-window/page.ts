import type { OwnedKey, OwnedSettings } from "../config-document.ts";
import type { InstallProgress } from "../gurobi.ts";
import type {
	GurobiInstall,
	Pending,
	SaveResult,
	SettingsBridge,
	SettingsCheck,
} from "./bridge.ts";

const GB = 1e9;
const MB = 1e6;
const NO_LIMIT_WARNING = "A large solve may use swap and take a long time.";
const SVG = "http://www.w3.org/2000/svg";

const bridge = (window as unknown as { settings: SettingsBridge }).settings;

function element<T extends HTMLElement = HTMLElement>(id: string): T {
	return document.getElementById(id) as T;
}

const folder = element<HTMLInputElement>("folder");
const changeFolder = element<HTMLButtonElement>("change-folder");
const history = element<HTMLInputElement>("history");
const gitPath = element<HTMLInputElement>("git-path");
const chooseGit = element<HTMLButtonElement>("choose-git");
const solves = element<HTMLInputElement>("solves");
const share = element<HTMLInputElement>("share");
const logLevel = element<HTMLSelectElement>("log-level");
const logFile = element<HTMLInputElement>("log-file");
const usage = element<HTMLInputElement>("usage");
const usageHint = element("usage-hint");
const productTips = element<HTMLInputElement>("product-tips");
const attempts = element<HTMLInputElement>("attempts");
const backoff = element<HTMLInputElement>("backoff");
const backoffRate = element<HTMLInputElement>("backoff-rate");
const endpoint = element<HTMLInputElement>("endpoint");
const aiClients = element<HTMLInputElement>("ai-clients");
const aiDeletes = element<HTMLInputElement>("ai-deletes");
const save = element<HTMLButtonElement>("save");
const warning = element("warning");
const refusal = element("refusal");
const each = element("each");
const shareRow = element("share-row");
const fixedRow = element("fixed-row");
const unlimitedRow = element("unlimited-row");
const solvesControls: readonly (HTMLInputElement | HTMLButtonElement)[] = [
	solves,
	element<HTMLButtonElement>("solves-down"),
	element<HTMLButtonElement>("solves-up"),
];
const controls: readonly (HTMLInputElement | HTMLButtonElement)[] = [
	...solvesControls,
	share,
	element<HTMLButtonElement>("use-share"),
	element<HTMLButtonElement>("use-no-limit"),
	element<HTMLButtonElement>("use-share-not-unlimited"),
	logFile,
	aiClients,
	aiDeletes,
	attempts,
	backoff,
	backoffRate,
	endpoint,
];

let view: Awaited<ReturnType<SettingsBridge["view"]>>;
let chosenFolder: string | undefined;
let shownHistory = false;
let shownGitPath = "";
let shownSolves = "";
let shownShare = "";
/** `undefined` keeps what the document holds. */
let chosenMemory: "share" | "unlimited" | undefined;
let shownLevel = "";
let shownLogFile = true;
let shownUsage = false;
let shownProductTips = true;
let canSendUsageEvents = false;
let shownAttempts = "";
let shownBackoff = "";
let shownBackoffRate = "";
let shownEndpoint = "";
let shownAiClients = false;
let shownAiDeletes = false;
/** The Gurobi keys an install or a choice changed, waiting for Save. A key present as
 * `undefined` is removed. */
let stagedGurobi: Partial<Record<GurobiKey, string | undefined>> = {};
let stagedBeforeRemove: typeof stagedGurobi = {};
/** The document's Gurobi keys before a save wrote the staged ones, so the staged keys
 * survive the save's rollback. */
let gurobiBeforeSave: GurobiKeys | undefined;
let gurobiBusy = false;
let gurobiProgress: InstallProgress | undefined;
let checked: SettingsCheck | undefined;
let checks = 0;
let saving = false;

type GurobiKey = "gurobi.package_path" | "gurobi.licence_file";
type GurobiKeys = Pick<OwnedSettings, GurobiKey>;
const GUROBI_KEYS: readonly GurobiKey[] = [
	"gurobi.package_path",
	"gurobi.licence_file",
];
const LICENCE_MISSING = "The licence file is missing. Gurobi is not offered.";
const NOT_OFFERED = "Gurobi is not offered.";

function sameGurobiKeys(one: GurobiKeys, other: GurobiKeys): boolean {
	return GUROBI_KEYS.every((key) => one[key] === other[key]);
}

function shownGurobi(key: GurobiKey): string | null | undefined {
	return Object.hasOwn(stagedGurobi, key)
		? stagedGurobi[key]
		: view.settings[key];
}

function formatGigabytes(bytes: number): string {
	return `${(bytes / GB).toFixed(1)} GB`;
}

/** A hand-set limit beside no limit, or a no limit that is not a boolean, shows as no
 * limit, with the backend's refusal on it. */
function shownMemory(): "share" | "fixed" | "unlimited" {
	if (view.settings["compute.solve_memory_unlimited"] !== false) {
		return "unlimited";
	}
	return view.settings["compute.solve_memory_limit_bytes"] === undefined
		? "share"
		: "fixed";
}

function isEditable(): boolean {
	return view.access.kind === "file";
}

function shownFolder(): string {
	return chosenFolder ?? view.storage.folder;
}

/** Another kind, such as POSTGRESQL, can be set only in the config file. */
function isHistoryKnown(): boolean {
	const kind = view.settings["storage.warehouse_kind"];
	return kind === "GIT" || kind === "NON_VERSIONED";
}

/** Only what the user changed, compared as typed, so a fraction such as 0.333 that does
 * not survive the round trip through a percentage is not counted as a change. */
function changes(): Partial<OwnedSettings> {
	const changed: Partial<Record<OwnedKey, unknown>> = {};
	if (shownFolder() !== view.storage.folder) {
		changed["storage.root_path"] = shownFolder();
	}
	if (history.checked !== shownHistory) {
		changed["storage.warehouse_kind"] = history.checked
			? "GIT"
			: "NON_VERSIONED";
	}
	if (gitPath.value !== shownGitPath) {
		changed["storage.warehouse_settings.git_path"] =
			gitPath.value.trim() || undefined;
	}
	if (solves.value !== shownSolves) {
		changed["durable.worker_concurrency"] = solves.valueAsNumber;
	}
	if (share.value !== shownShare) {
		changed["compute.solve_memory_fraction"] = share.valueAsNumber / 100;
	}
	if (chosenMemory !== undefined) {
		if (view.settings["compute.solve_memory_limit_bytes"] !== undefined) {
			changed["compute.solve_memory_limit_bytes"] = undefined;
		}
		if (chosenMemory !== shownMemory()) {
			changed["compute.solve_memory_unlimited"] = chosenMemory === "unlimited";
		}
	}
	if (logFile.checked !== shownLogFile) {
		changed["logging.file"] = logFile.checked ? undefined : null;
	}
	if (logFile.checked && logLevel.value !== shownLevel) {
		changed["logging.file.level"] = logLevel.value;
	}
	if (usage.checked !== shownUsage) {
		changed["telemetry.enabled"] = usage.checked;
	}
	if (endpoint.value !== shownEndpoint) {
		changed["telemetry.endpoint"] = endpoint.value.trim() || undefined;
	}
	if (attempts.value !== shownAttempts) {
		changed["durable.max_attempts"] = attempts.valueAsNumber;
	}
	if (backoff.value !== shownBackoff) {
		changed["durable.backoff_seconds"] = backoff.valueAsNumber;
	}
	if (backoffRate.value !== shownBackoffRate) {
		changed["durable.backoff_rate"] = backoffRate.valueAsNumber;
	}
	// A checkbox shows a refused value as unticked, so a save writes what it shows.
	if (
		aiClients.checked !== shownAiClients ||
		typeof view.settings["mcp.enabled"] !== "boolean"
	) {
		changed["mcp.enabled"] = aiClients.checked;
	}
	if (
		aiDeletes.checked !== shownAiDeletes ||
		typeof view.settings["mcp.allow_deletes"] !== "boolean"
	) {
		changed["mcp.allow_deletes"] = aiDeletes.checked;
	}
	for (const [key, value] of Object.entries(stagedGurobi)) {
		if (value !== view.settings[key as GurobiKey]) {
			changed[key as GurobiKey] = value;
		}
	}
	return changed as Partial<OwnedSettings>;
}

/** Copies the frontend's `FieldControl`: a coloured border, and an icon whose tooltip
 * holds the message, which is also the control's accessible description. */
function showMessage(
	controlId: string,
	message: string | undefined,
	kind: "error" | "warning",
): void {
	const control = element(controlId);
	const target = control.querySelector("input") ?? control.firstElementChild;
	control.querySelector(".message")?.remove();
	control.dataset.state = message === undefined ? "" : kind;
	if (!(target instanceof HTMLElement)) {
		return;
	}
	const messageId = `${controlId}-message`;
	// The first call reads the description the page gives the control, before any message.
	target.dataset.ownDescription ??=
		target.getAttribute("aria-describedby") ?? "";
	const ownDescription = target.dataset.ownDescription;
	if (message === undefined) {
		target.removeAttribute("aria-invalid");
		if (ownDescription) {
			target.setAttribute("aria-describedby", ownDescription);
		} else {
			target.removeAttribute("aria-describedby");
		}
		return;
	}
	if (kind === "error") {
		target.setAttribute("aria-invalid", "true");
	} else {
		target.removeAttribute("aria-invalid");
	}
	target.setAttribute(
		"aria-describedby",
		ownDescription ? `${messageId} ${ownDescription}` : messageId,
	);
	const holder = document.createElement("span");
	holder.className = "message";
	const spoken = document.createElement("span");
	spoken.id = messageId;
	spoken.className = "sr-only";
	spoken.setAttribute("role", kind === "error" ? "alert" : "status");
	spoken.textContent = message;
	const tooltip = document.createElement("span");
	tooltip.className = "tooltip";
	tooltip.setAttribute("aria-hidden", "true");
	tooltip.textContent = message;
	holder.append(icon(), spoken, tooltip);
	control.append(holder);
}

function icon(): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("icon");
	const circle = document.createElementNS(SVG, "circle");
	circle.setAttribute("cx", "8");
	circle.setAttribute("cy", "8");
	circle.setAttribute("r", "7");
	const mark = document.createElementNS(SVG, "path");
	mark.setAttribute("d", "M8 4v5M8 11.2v.1");
	svg.append(circle, mark);
	return svg;
}

function render(): void {
	const readOnly = !isEditable();
	const memory = chosenMemory ?? shownMemory();
	shareRow.hidden = memory !== "share";
	fixedRow.hidden = memory !== "fixed";
	unlimitedRow.hidden = memory !== "unlimited";
	for (const control of controls) {
		control.disabled = readOnly || saving;
	}
	for (const control of solvesControls) {
		control.disabled ||= memory === "unlimited";
	}
	renderStorage(readOnly);
	renderDiagnostics(readOnly);
	renderAiClients();
	renderGurobi(readOnly);
	const errors = checked?.errors ?? {};
	showMessage(
		"solves-control",
		errors["durable.worker_concurrency"] ??
			(checked?.overcommitted
				? "Together, the solves may use more than 80% of memory. Use fewer solves."
				: undefined),
		errors["durable.worker_concurrency"] === undefined ? "warning" : "error",
	);
	showMessage(
		"share-control",
		errors["compute.solve_memory_fraction"],
		"error",
	);
	showMessage(
		"fixed-control",
		errors["compute.solve_memory_limit_bytes"],
		"error",
	);
	const unlimitedError = errors["compute.solve_memory_unlimited"];
	showMessage(
		"unlimited-control",
		unlimitedError ?? (memory === "unlimited" ? NO_LIMIT_WARNING : undefined),
		unlimitedError === undefined ? "warning" : "error",
	);
	const valid = Object.keys(errors).length === 0;
	each.hidden =
		checked?.solveBytes === undefined ||
		errors["durable.worker_concurrency"] !== undefined ||
		errors["compute.solve_memory_fraction"] !== undefined ||
		errors["compute.solve_memory_limit_bytes"] !== undefined;
	if (checked?.solveBytes !== undefined) {
		each.textContent = `Each solve may use up to ${formatGigabytes(checked.solveBytes)}.`;
	}
	productTips.disabled = saving;
	const configChanged = Object.keys(changes()).length > 0;
	save.disabled =
		saving ||
		gurobiBusy ||
		!warning.hidden ||
		(configChanged
			? readOnly || !valid
			: productTips.checked === shownProductTips);
	element<HTMLButtonElement>("cancel").disabled = saving;
}

function renderStorage(readOnly: boolean): void {
	const { storage, access } = view;
	const shown = shownFolder();
	folder.value = shown;
	folder.title = shown;
	folder.disabled = readOnly || saving || storage.fixedBy !== undefined;
	changeFolder.disabled = folder.disabled;
	element("old-folder-row").hidden = shown === storage.folder;
	element("settings-file").hidden =
		shown === storage.defaultFolder || access.kind === "inline";
	history.disabled = readOnly || saving || !isHistoryKnown();
	gitPath.disabled = readOnly || saving;
	chooseGit.disabled = gitPath.disabled;
	const noGit = history.checked && gitPath.value === "" && !storage.gitFound;
	element("git-row").hidden =
		shownGitPath === "" && gitPath.value === "" && !noGit;
	const errors = checked?.errors ?? {};
	showMessage("folder-control", errors["storage.root_path"], "error");
	showMessage(
		"history-control",
		isHistoryKnown()
			? undefined
			: `The config file sets the storage to ${view.settings["storage.warehouse_kind"]}. Change it there.`,
		"warning",
	);
	const gitError = errors["storage.warehouse_settings.git_path"];
	showMessage(
		"git-control",
		gitError ??
			(noGit
				? "Git is not installed, so Conductor keeps no history. Install git, or choose the program."
				: undefined),
		gitError === undefined ? "warning" : "error",
	);
}

function joinShown(...parts: (string | null | undefined)[]): string {
	return parts.filter((part) => typeof part === "string").join(" · ");
}

function renderGurobi(readOnly: boolean): void {
	const { gurobi } = view;
	element("gurobi-row").hidden = gurobi.kind === "unavailable";
	if (gurobi.kind === "unavailable") {
		element("gurobi-note").hidden = true;
		return;
	}
	const packagePath = shownGurobi("gurobi.package_path");
	const licence = shownGurobi("gurobi.licence_file");
	const pinned = gurobi.kind === "managed" ? gurobi.pinnedVersion : undefined;
	const installedVersion =
		gurobi.kind !== "managed" || packagePath === undefined
			? undefined
			: Object.hasOwn(stagedGurobi, "gurobi.package_path")
				? gurobi.pinnedVersion
				: gurobi.installedVersion;
	const progress = gurobiProgress;
	const status = element("gurobi-status");
	status.textContent =
		progress !== undefined
			? `Downloading… ${(progress.receivedBytes / MB).toFixed(1)} of ${(progress.totalBytes / MB).toFixed(1)} MB`
			: gurobi.kind === "hand-set"
				? joinShown(packagePath, licence)
				: installedVersion === undefined
					? "Not added"
					: joinShown(installedVersion, licence);
	status.title = status.textContent;
	const managed = gurobi.kind === "managed" && progress === undefined;
	const installed = managed && installedVersion !== undefined;
	const idle = !readOnly && !saving && !gurobiBusy && warning.hidden;
	const removing =
		Object.hasOwn(stagedGurobi, "gurobi.package_path") &&
		packagePath === undefined &&
		typeof view.settings["gurobi.package_path"] === "string";
	const shown: Record<string, boolean> = {
		"add-gurobi": managed && installedVersion === undefined && !removing,
		"undo-gurobi": managed && removing,
		"update-gurobi": installed && installedVersion !== pinned,
		"change-licence": installed,
		"remove-gurobi": installed,
		"cancel-gurobi": progress !== undefined,
	};
	for (const [id, visible] of Object.entries(shown)) {
		const button = element<HTMLButtonElement>(id);
		button.hidden = !visible;
		button.disabled =
			id !== "cancel-gurobi" &&
			(!idle ||
				(gurobi.kind === "managed" &&
					gurobi.applyFirst === true &&
					(id === "add-gurobi" || id === "update-gurobi")));
	}
	const staged = GUROBI_KEYS.some(
		(key) =>
			Object.hasOwn(stagedGurobi, key) &&
			stagedGurobi[key] !== view.settings[key],
	);
	const offered = staged ? "pending" : gurobi.offered;
	const licenceFound =
		licence !== view.settings["gurobi.licence_file"] || gurobi.licenceFound;
	const note =
		!(installed || gurobi.kind === "hand-set") || offered === "yes"
			? undefined
			: !licenceFound
				? LICENCE_MISSING
				: offered === "no"
					? NOT_OFFERED
					: undefined;
	const noteElement = element("gurobi-note");
	noteElement.hidden = note === undefined;
	noteElement.textContent = note ?? "";
	const errors = checked?.errors ?? {};
	showMessage(
		"gurobi-control",
		errors["gurobi.package_path"] ?? errors["gurobi.licence_file"],
		"error",
	);
}

function renderDiagnostics(readOnly: boolean): void {
	const errors = checked?.errors ?? {};
	logLevel.disabled = readOnly || saving || !logFile.checked;
	showMessage("log-level-control", errors["logging.file.level"], "error");
	const typed = endpoint.value.trim();
	const hasEndpoint =
		typed !== "" && errors["telemetry.endpoint"] === undefined;
	usage.disabled = readOnly || saving || (!usage.checked && !hasEndpoint);
	showMessage("usage-control", errors["telemetry.enabled"], "error");
	usageHint.hidden =
		usage.checked || hasEndpoint || errors["telemetry.enabled"] !== undefined;
	if (!usageHint.hidden) {
		usage.setAttribute("aria-describedby", usageHint.id);
	}
	showMessage("attempts-control", errors["durable.max_attempts"], "error");
	showMessage("backoff-control", errors["durable.backoff_seconds"], "error");
	showMessage("backoff-rate-control", errors["durable.backoff_rate"], "error");
	showMessage("ai-clients-control", errors["mcp.enabled"], "error");
	showMessage("ai-deletes-control", errors["mcp.allow_deletes"], "error");
	showMessage(
		"endpoint-control",
		errors["telemetry.endpoint"] ??
			(usage.checked && typed === ""
				? "Telemetry needs an endpoint"
				: undefined),
		"error",
	);
}

/** A level the four choices leave out, such as CRITICAL, is shown as it stands. */
function showLevel(level: string): void {
	for (const option of [...logLevel.options]) {
		if (option.dataset.extra !== undefined) {
			option.remove();
		}
	}
	if (![...logLevel.options].some((option) => option.value === level)) {
		const extra = new Option(level, level);
		extra.dataset.extra = "";
		logLevel.add(extra);
	}
	logLevel.value = level;
}

async function recheck(): Promise<void> {
	const asked = ++checks;
	const result = await bridge.check(changes());
	if (asked === checks) {
		checked = result;
		render();
	}
}

function showRefusal(message: string | undefined): void {
	refusal.hidden = message === undefined;
	refusal.textContent = message ?? "";
}

function showPending(pending: Pending | undefined): void {
	const banner = element("pending");
	banner.hidden = pending === undefined;
	banner.textContent =
		pending === undefined
			? ""
			: pending.waitingFor === "backend"
				? "Conductor applies these settings when its server answers."
				: `Settings are waiting to apply. ${running(pending.count)}.`;
}

function running(count: number): string {
	return `${count} ${count === 1 ? "solve is" : "solves are"} running`;
}

function showReadOnly(): void {
	const note = element("read-only");
	const text = element("read-only-text");
	const openFile = element<HTMLButtonElement>("open-file");
	const { access } = view;
	note.hidden = access.kind === "file";
	openFile.hidden = access.kind !== "unreadable";
	text.textContent =
		access.kind === "unreadable"
			? `${access.path} cannot be read, so these settings cannot be changed here: ${access.error}`
			: access.kind === "inline"
				? access.error === undefined
					? "TZ_PS_CONDUCTOR_CONFIG holds these settings, so they cannot be changed here."
					: `TZ_PS_CONDUCTOR_CONFIG cannot be read: ${access.error}`
				: "";
}

function renderAiClients(): void {
	element("ai-deletes-row").hidden = !aiClients.checked;
	const url = view.mcpUrl;
	element("mcp-connect").hidden = !aiClients.checked || url === undefined;
	element("mcp-down").hidden = !aiClients.checked || url !== undefined;
	const unsaved = element("mcp-unsaved");
	unsaved.hidden = view.mcpServed === true && shownAiClients;
	unsaved.textContent = shownAiClients
		? "Agents can connect once the saved settings apply."
		: "Save and apply to let agents connect.";
	const deletes = element("mcp-deletes-unapplied");
	deletes.hidden =
		!aiClients.checked ||
		view.mcpServed !== true ||
		view.mcpAllowsDeletes === undefined ||
		view.mcpAllowsDeletes === shownAiDeletes;
	deletes.textContent = view.mcpAllowsDeletes
		? "Agents can delete networks until the saved settings apply."
		: "Agents can delete networks once the saved settings apply.";
	if (url === undefined) {
		return;
	}
	element("mcp-url").textContent = url;
	element("mcp-prompt").textContent =
		`Add an MCP server named \`conductor\` that uses the Streamable HTTP transport at ${url}, then list my Conductor projects.`;
}

async function copyPrompt(): Promise<void> {
	const button = element("copy-prompt");
	const failed = element("copy-failed");
	try {
		await navigator.clipboard.writeText(
			element("mcp-prompt").textContent ?? "",
		);
	} catch {
		failed.hidden = false;
		return;
	}
	failed.hidden = true;
	button.textContent = "Copied";
	setTimeout(() => {
		button.textContent = "Copy";
	}, 1500);
}

async function load(): Promise<void> {
	const before = view as typeof view | undefined;
	view = await bridge.view();
	const { settings, machine } = view;
	const { storage, fileManager, access } = view;
	chosenFolder = undefined;
	if (before === undefined) {
		stagedGurobi = {};
	} else if (!sameGurobiKeys(before.settings, settings)) {
		const rolledBack =
			gurobiBeforeSave !== undefined &&
			sameGurobiKeys(settings, gurobiBeforeSave);
		if (sameGurobiKeys(settings, { ...before.settings, ...stagedGurobi })) {
			gurobiBeforeSave = before.settings;
		} else {
			gurobiBeforeSave = undefined;
			if (!rolledBack) {
				stagedGurobi = {};
			}
		}
	}
	const fixedBy = element("fixed-by");
	fixedBy.hidden = storage.fixedBy === undefined;
	fixedBy.textContent = `The environment variable ${storage.fixedBy} sets this folder, so you cannot change it here.`;
	element("settings-file").textContent =
		access.kind === "inline"
			? ""
			: `Your settings stay in ${access.path}. Do not delete that folder.`;
	element("old-folder-text").textContent =
		`Conductor does not move your data. It stays in ${storage.folder}.`;
	element("show-folder").textContent = `Show in ${fileManager}`;
	const showOld = element("show-old-folder");
	showOld.textContent = `Show in ${fileManager}`;
	showOld.setAttribute("aria-label", `Show the old folder in ${fileManager}`);
	shownHistory = settings["storage.warehouse_kind"] === "GIT";
	history.checked = shownHistory;
	shownGitPath = settings["storage.warehouse_settings.git_path"] ?? "";
	gitPath.value = shownGitPath;
	shownSolves = String(settings["durable.worker_concurrency"]);
	shownShare = String(
		Math.round(settings["compute.solve_memory_fraction"] * 1000) / 10,
	);
	chosenMemory = undefined;
	solves.value = shownSolves;
	solves.max = String(machine.cpus);
	share.value = shownShare;
	element("share-of").textContent =
		`% of ${formatGigabytes(machine.memoryBytes)}`;
	const limit = settings["compute.solve_memory_limit_bytes"];
	element("fixed").textContent =
		limit === undefined
			? ""
			: `${formatGigabytes(limit)} per solve, set in the config file`;
	const level = settings["logging.file.level"];
	shownLevel = typeof level === "string" ? level.toUpperCase() : String(level);
	showLevel(shownLevel);
	shownLogFile = settings["logging.file"] !== null;
	logFile.checked = shownLogFile;
	shownUsage = settings["telemetry.enabled"] === true;
	usage.checked = shownUsage;
	shownProductTips = view.productTips;
	productTips.checked = shownProductTips;
	canSendUsageEvents = view.canSendUsageEvents;
	shownEndpoint = settings["telemetry.endpoint"] ?? "";
	endpoint.value = shownEndpoint;
	shownAiClients = settings["mcp.enabled"] === true;
	aiClients.checked = shownAiClients;
	shownAiDeletes = settings["mcp.allow_deletes"] === true;
	aiDeletes.checked = shownAiDeletes;
	shownAttempts = String(settings["durable.max_attempts"]);
	attempts.value = shownAttempts;
	shownBackoff = String(settings["durable.backoff_seconds"]);
	backoff.value = shownBackoff;
	shownBackoffRate = String(settings["durable.backoff_rate"]);
	backoffRate.value = shownBackoffRate;
	showReadOnly();
	showPending(view.pending);
	await recheck();
}

async function submit(when: "ask" | "now" | "when finished"): Promise<void> {
	saving = true;
	warning.hidden = true;
	showRefusal(undefined);
	render();
	let result: SaveResult;
	try {
		if (productTips.checked !== shownProductTips) {
			if (canSendUsageEvents) {
				// The backend reads the choice as it launches, so the save's restart is what
				// applies it, and the save keeps the choice only once it restarts.
				await bridge.stageProductTips(productTips.checked);
			} else {
				await bridge.setProductTips(productTips.checked);
				shownProductTips = productTips.checked;
				if (Object.keys(changes()).length === 0) {
					window.close();
					return;
				}
			}
		}
		result =
			when === "when finished"
				? await bridge.saveWhenFinished(changes())
				: when === "now"
					? await bridge.saveNow(changes())
					: await bridge.save(changes());
	} catch (error) {
		saving = false;
		showRefusal((error as Error).message);
		render();
		return;
	}
	saving = false;
	switch (result.outcome) {
		case "applied":
		case "stopped":
			window.close();
			return;
		case "runs in progress":
		case "runs unknown":
			element("warning-text").textContent =
				result.outcome === "runs unknown"
					? "Conductor cannot tell whether solves are running. If you apply now, any that are running start again from their last checkpoint."
					: `${running(result.count)}. If you apply now, they start again from their last checkpoint.`;
			warning.hidden = false;
			element("restart-now").focus();
			break;
		case "waiting":
			await load();
			break;
		case "installing":
			showRefusal("Gurobi is still downloading. Wait for it, or cancel it.");
			break;
		case "invalid":
			checked = { ...(checked as SettingsCheck), errors: result.errors };
			break;
		case "read-only":
			await load();
			break;
		case "rolled back":
		case "not written":
		case "not restored":
			showRefusal(result.message);
			break;
	}
	render();
}

function step(by: number): void {
	const next =
		(Number.isNaN(solves.valueAsNumber) ? 0 : solves.valueAsNumber) + by;
	solves.value = String(Math.min(Math.max(next, 1), view.machine.cpus));
	void recheck();
}

function selectTab(tab: HTMLElement): void {
	for (const other of document.querySelectorAll<HTMLElement>('[role="tab"]')) {
		const selected = other === tab;
		other.setAttribute("aria-selected", String(selected));
		other.tabIndex = selected ? 0 : -1;
		element(other.getAttribute("aria-controls") ?? "").hidden = !selected;
	}
	tab.focus();
}

function moveTab(event: KeyboardEvent): void {
	const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
	const at = tabs.indexOf(event.target as HTMLElement);
	const by =
		event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
	const next = tabs[(at + by + tabs.length) % tabs.length];
	if (by !== 0 && next !== undefined) {
		event.preventDefault();
		selectTab(next);
	}
}

for (const tab of document.querySelectorAll<HTMLElement>('[role="tab"]')) {
	tab.addEventListener("click", () => selectTab(tab));
	tab.addEventListener("keydown", moveTab);
}
chooseGit.addEventListener("click", async () => {
	const chosen = await bridge.chooseProgram(gitPath.value);
	if (chosen !== undefined) {
		gitPath.value = chosen;
		void recheck();
	}
});
changeFolder.addEventListener("click", async () => {
	const chosen = await bridge.chooseFolder(shownFolder());
	if (chosen !== undefined) {
		chosenFolder = chosen;
		void recheck();
	}
});
element("show-folder").addEventListener(
	"click",
	() => void bridge.showFolder(shownFolder()),
);
element("show-old-folder").addEventListener(
	"click",
	() => void bridge.showFolder(view.storage.folder),
);
async function installGurobi(run: () => Promise<GurobiInstall>): Promise<void> {
	gurobiBusy = true;
	showRefusal(undefined);
	render();
	try {
		const result = await run();
		if (result.outcome === "installed") {
			stagedGurobi = {
				"gurobi.package_path": result.folder,
				"gurobi.licence_file":
					result.licenceFile ?? shownGurobi("gurobi.licence_file") ?? undefined,
			};
		} else if (result.outcome === "refused") {
			showRefusal(result.message);
		}
	} catch (error) {
		showRefusal((error as Error).message);
	} finally {
		gurobiBusy = false;
		gurobiProgress = undefined;
	}
	render();
	void recheck();
}

element("add-gurobi").addEventListener(
	"click",
	() => void installGurobi(() => bridge.addGurobi()),
);
element("update-gurobi").addEventListener(
	"click",
	() => void installGurobi(() => bridge.updateGurobi()),
);
element("cancel-gurobi").addEventListener(
	"click",
	() => void bridge.cancelGurobi(),
);
element("change-licence").addEventListener("click", async () => {
	const chosen = await bridge.chooseLicence(
		shownGurobi("gurobi.licence_file") ?? "",
	);
	if (chosen !== undefined) {
		stagedGurobi = { ...stagedGurobi, "gurobi.licence_file": chosen };
		render();
		void recheck();
	}
});
element("undo-gurobi").addEventListener("click", () => {
	stagedGurobi = stagedBeforeRemove;
	render();
	void recheck();
});
element("remove-gurobi").addEventListener("click", () => {
	stagedBeforeRemove = stagedGurobi;
	stagedGurobi = {
		"gurobi.package_path": undefined,
		"gurobi.licence_file": undefined,
	};
	render();
	void recheck();
});
bridge.onGurobiProgress((progress) => {
	if (gurobiBusy) {
		gurobiProgress = progress;
		render();
	}
});
history.addEventListener("change", () => void recheck());
gitPath.addEventListener("input", () => void recheck());
solves.addEventListener("input", () => void recheck());
share.addEventListener("input", () => void recheck());
element("solves-down").addEventListener("click", () => step(-1));
element("solves-up").addEventListener("click", () => step(1));
function chooseMemory(memory: "share" | "unlimited", focus: HTMLElement): void {
	chosenMemory = memory;
	if (memory === "unlimited") {
		solves.value = "1";
	}
	render();
	focus.focus();
	void recheck();
}

element("use-share").addEventListener("click", () =>
	chooseMemory("share", share),
);
element("use-share-not-unlimited").addEventListener("click", () =>
	chooseMemory("share", share),
);
element("use-no-limit").addEventListener("click", () =>
	chooseMemory("unlimited", element("use-share-not-unlimited")),
);
element("open-file").addEventListener("click", () => void bridge.openFile());
element("open-logs").addEventListener("click", () => void bridge.openLogs());
element("copy-prompt").addEventListener("click", () => void copyPrompt());
logLevel.addEventListener("change", () => void recheck());
productTips.addEventListener("change", render);
for (const box of [logFile, usage, aiClients, aiDeletes]) {
	box.addEventListener("change", () => void recheck());
}
for (const field of [attempts, backoff, backoffRate, endpoint]) {
	field.addEventListener("input", () => void recheck());
}
element("cancel").addEventListener("click", () => window.close());
save.addEventListener("click", () => void submit("ask"));
element("restart-now").addEventListener("click", () => void submit("now"));
element("apply-later").addEventListener(
	"click",
	() => void submit("when finished"),
);
bridge.onPending((pending, result) => {
	showPending(pending);
	if (pending !== undefined) {
		return;
	}
	if (result !== undefined && "message" in result) {
		showRefusal(result.message);
		void load();
		return;
	}
	void bridge.view().then((fresh) => {
		view = fresh;
		render();
	});
});
element("warning-cancel").addEventListener("click", () => {
	warning.hidden = true;
	render();
	save.focus();
});

void load();
