import type { OwnedKey, OwnedSettings } from "../config-document.ts";
import type {
	Pending,
	SaveResult,
	SettingsBridge,
	SettingsCheck,
} from "./bridge.ts";

const GB = 1e9;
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
let shownAttempts = "";
let shownBackoff = "";
let shownBackoffRate = "";
let shownEndpoint = "";
let shownAiClients = false;
let checked: SettingsCheck | undefined;
let checks = 0;
let saving = false;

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
	if (aiClients.checked !== shownAiClients) {
		changed["mcp.enabled"] = aiClients.checked;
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
	if (message === undefined) {
		target.removeAttribute("aria-invalid");
		target.removeAttribute("aria-describedby");
		return;
	}
	if (kind === "error") {
		target.setAttribute("aria-invalid", "true");
	} else {
		target.removeAttribute("aria-invalid");
	}
	target.setAttribute("aria-describedby", messageId);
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
	const url = view.mcpUrl;
	element("mcp-connect").hidden = !aiClients.checked || url === undefined;
	element("mcp-down").hidden = !aiClients.checked || url !== undefined;
	element("mcp-unsaved").hidden = shownAiClients;
	if (url === undefined) {
		return;
	}
	element("mcp-url").textContent = url;
	element("claude-code-snippet").textContent =
		`claude mcp add --transport http conductor ${url}`;
	element("cursor-snippet").textContent = JSON.stringify(
		{ mcpServers: { conductor: { url } } },
		null,
		2,
	);
	element("claude-desktop-snippet").textContent = JSON.stringify(
		{
			mcpServers: {
				conductor: { command: "npx", args: ["-y", "mcp-remote", url] },
			},
		},
		null,
		2,
	);
}

async function load(): Promise<void> {
	view = await bridge.view();
	const { settings, machine } = view;
	const { storage, fileManager, access } = view;
	chosenFolder = undefined;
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
	shownEndpoint = settings["telemetry.endpoint"] ?? "";
	endpoint.value = shownEndpoint;
	shownAiClients = settings["mcp.enabled"] === true;
	aiClients.checked = shownAiClients;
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
			await bridge.setProductTips(productTips.checked);
			shownProductTips = productTips.checked;
			if (Object.keys(changes()).length === 0) {
				window.close();
				return;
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
logLevel.addEventListener("change", () => void recheck());
productTips.addEventListener("change", render);
for (const box of [logFile, usage, aiClients]) {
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
	if (result !== undefined && "message" in result) {
		showRefusal(result.message);
		void load();
	}
});
element("warning-cancel").addEventListener("click", () => {
	warning.hidden = true;
	render();
	save.focus();
});

void load();
