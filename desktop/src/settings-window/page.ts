import type { OwnedKey, OwnedSettings } from "../config-document.ts";
import type {
	Pending,
	SaveResult,
	SettingsBridge,
	SettingsCheck,
	SettingsView,
} from "./bridge.ts";

const GB = 1e9;
const SVG = "http://www.w3.org/2000/svg";

const bridge = (window as unknown as { settings: SettingsBridge }).settings;

function element<T extends HTMLElement = HTMLElement>(id: string): T {
	return document.getElementById(id) as T;
}

const folder = element<HTMLInputElement>("folder");
const changeFolder = element<HTMLButtonElement>("change-folder");
const history = element<HTMLInputElement>("history");
const gitPath = element<HTMLInputElement>("git-path");
const solves = element<HTMLInputElement>("solves");
const share = element<HTMLInputElement>("share");
const logLevel = element<HTMLSelectElement>("log-level");
const logFile = element<HTMLInputElement>("log-file");
const usage = element<HTMLInputElement>("usage");
const attempts = element<HTMLInputElement>("attempts");
const backoff = element<HTMLInputElement>("backoff");
const backoffRate = element<HTMLInputElement>("backoff-rate");
const endpoint = element<HTMLInputElement>("endpoint");
const save = element<HTMLButtonElement>("save");
const warning = element("warning");
const refusal = element("refusal");
const each = element("each");
const shareRow = element("share-row");
const fixedRow = element("fixed-row");
const controls: readonly (HTMLInputElement | HTMLButtonElement)[] = [
	solves,
	share,
	element<HTMLButtonElement>("solves-down"),
	element<HTMLButtonElement>("solves-up"),
	element<HTMLButtonElement>("use-share"),
	logFile,
	attempts,
	backoff,
	backoffRate,
	endpoint,
];
const NO_ENDPOINT = "Set an endpoint under Advanced first";

let view: SettingsView;
let chosenFolder: string | undefined;
let shownHistory = false;
let shownGitPath = "";
let shownSolves = "";
let shownShare = "";
let useShare = false;
let shownLevel = "";
let shownLogFile = true;
let shownUsage = false;
let shownAttempts = "";
let shownBackoff = "";
let shownBackoffRate = "";
let shownEndpoint = "";
let checked: SettingsCheck | undefined;
let checks = 0;
let saving = false;

function formatGigabytes(bytes: number): string {
	return `${(bytes / GB).toFixed(1)} GB`;
}

function editable(): boolean {
	return view.access.kind === "file";
}

function shownFolder(): string {
	return chosenFolder ?? view.storage.folder;
}

/** Another kind, such as POSTGRESQL, can be set only in the config file. */
function historyKnown(): boolean {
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
	if (history.checked && gitPath.value !== shownGitPath) {
		changed["storage.git_path"] = gitPath.value.trim() || undefined;
	}
	if (solves.value !== shownSolves) {
		changed["durable.worker_concurrency"] = solves.valueAsNumber;
	}
	if (share.value !== shownShare) {
		changed["compute.solve_memory_fraction"] = share.valueAsNumber / 100;
	}
	if (useShare) {
		changed["compute.solve_memory_limit_bytes"] = undefined;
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
	const readOnly = !editable();
	const hasLimit =
		!useShare &&
		view.settings["compute.solve_memory_limit_bytes"] !== undefined;
	shareRow.hidden = hasLimit;
	fixedRow.hidden = !hasLimit;
	for (const control of controls) {
		control.disabled = readOnly || saving;
	}
	renderStorage(readOnly);
	renderDiagnostics(readOnly);
	const errors = checked?.errors ?? {};
	showMessage(
		"solves-control",
		errors["durable.worker_concurrency"] ??
			(checked?.overcommitted
				? "Together, the solves may use more than 80% of memory"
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
	const valid = Object.keys(errors).length === 0;
	each.hidden =
		checked === undefined ||
		errors["durable.worker_concurrency"] !== undefined ||
		errors["compute.solve_memory_fraction"] !== undefined ||
		errors["compute.solve_memory_limit_bytes"] !== undefined;
	if (checked !== undefined) {
		each.textContent = `Each solve may use up to ${formatGigabytes(checked.solveBytes)}.`;
	}
	save.disabled =
		readOnly ||
		saving ||
		!valid ||
		!warning.hidden ||
		Object.keys(changes()).length === 0;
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
	history.disabled = readOnly || saving || !historyKnown();
	gitPath.disabled = readOnly || saving;
	element("git-row").hidden = !history.checked;
	const errors = checked?.errors ?? {};
	showMessage("folder-control", errors["storage.root_path"], "error");
	const historyError = history.checked ? undefined : errors["storage.git_path"];
	showMessage(
		"history-control",
		historyError ??
			(historyKnown()
				? undefined
				: `${view.settings["storage.warehouse_kind"]}, set in the config file`),
		historyError === undefined ? "warning" : "error",
	);
	showMessage(
		"git-control",
		history.checked ? errors["storage.git_path"] : undefined,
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
	const usageError = errors["telemetry.enabled"];
	showMessage(
		"usage-control",
		usageError ?? (!usage.checked && !hasEndpoint ? NO_ENDPOINT : undefined),
		usageError === undefined ? "warning" : "error",
	);
	showMessage("attempts-control", errors["durable.max_attempts"], "error");
	showMessage("backoff-control", errors["durable.backoff_seconds"], "error");
	showMessage("backoff-rate-control", errors["durable.backoff_rate"], "error");
	showMessage(
		"endpoint-control",
		errors["telemetry.endpoint"] ??
			(usage.checked && typed === ""
				? "Usage data needs an endpoint"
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
				? "Settings are waiting to apply. Waiting for the backend."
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
					? "TZ_PS_COMPOSER_CONFIG holds these settings, so they cannot be changed here."
					: `TZ_PS_COMPOSER_CONFIG cannot be read: ${access.error}`
				: "";
}

async function load(): Promise<void> {
	view = await bridge.view();
	const { settings, machine } = view;
	const { storage, fileManager, access } = view;
	chosenFolder = undefined;
	const fixedBy = element("fixed-by");
	fixedBy.hidden = storage.fixedBy === undefined;
	fixedBy.textContent = `Set by ${storage.fixedBy}`;
	element("settings-file").textContent =
		access.kind === "inline" ? "" : `Settings are kept in ${access.path}`;
	element("show-folder").textContent = `Show in ${fileManager}`;
	const showOld = element("show-old-folder");
	showOld.textContent = `Show in ${fileManager}`;
	showOld.setAttribute("aria-label", `Show the old folder in ${fileManager}`);
	shownHistory = settings["storage.warehouse_kind"] === "GIT";
	history.checked = shownHistory;
	shownGitPath = settings["storage.git_path"] ?? "";
	gitPath.value = shownGitPath;
	shownSolves = String(settings["durable.worker_concurrency"]);
	shownShare = String(
		Math.round(settings["compute.solve_memory_fraction"] * 1000) / 10,
	);
	useShare = false;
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
	shownEndpoint = settings["telemetry.endpoint"] ?? "";
	endpoint.value = shownEndpoint;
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
		result =
			when === "when finished"
				? await bridge.saveWhenFinished(changes())
				: await bridge.save(changes(), when === "now");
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
			element("warning-text").textContent =
				`${running(result.count)}. If you restart now, they start again from their last checkpoint.`;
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
			showRefusal(
				`Composer went back to the previous settings. ${result.message}`,
			);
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
element("use-share").addEventListener("click", () => {
	useShare = true;
	render();
	share.focus();
	void recheck();
});
element("open-file").addEventListener("click", () => void bridge.openFile());
element("open-logs").addEventListener("click", () => void bridge.openLogs());
logLevel.addEventListener("change", () => void recheck());
for (const box of [logFile, usage]) {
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
	if (result?.outcome === "rolled back") {
		showRefusal(
			`Composer went back to the previous settings. ${result.message}`,
		);
		void load();
	}
});
element("warning-cancel").addEventListener("click", () => {
	warning.hidden = true;
	render();
	save.focus();
});

void load();
