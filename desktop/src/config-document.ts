import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

export const CONFIG_VARIABLE = "TZ_PS_CONDUCTOR_CONFIG";
export const DEFAULT_ROOT = "~/tz-ps-conductor";
const DEFAULT_CONFIG_FILE = "config.json";
const MAPPING_SECTIONS = ["storage", "http_server", "mcp"];
const GIB = 1024 ** 3;
// The backend's SOLVE_LIMIT_FLOOR_BYTES, SMALLEST_DERIVED_SOLVE_LIMIT_BYTES,
// MAXIMUM_QUERY_LIMIT_BYTES, QUERY_LIMITS_PER_SOLVE_LIMIT,
// MEASURES_BACKFILL_PROCESSES, DEFAULT_MEASURES_LIMIT_BYTES and
// MOST_OF_THE_VISIBLE_MEMORY, in compute_config.py.
const SOLVE_LIMIT_FLOOR_BYTES = 4 * GIB;
const SMALLEST_SOLVE_LIMIT_BYTES = 256 * 1024 ** 2;
const MAXIMUM_QUERY_LIMIT_BYTES = GIB;
const QUERY_LIMITS_PER_SOLVE_LIMIT = 4;
const MEASURES_BACKFILL_PROCESSES = 1;
const DEFAULT_MEASURES_LIMIT_BYTES = 2 * GIB;
// Fixed, whatever the fraction is: the floor's cap and the line past which solves warn.
const SHARE_OF_MEMORY_FOR_SOLVES = 0.8;
const LOG_LEVELS = new Set(["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]);

export type ConfigDocument = Record<string, unknown>;

/** Where the document `serve` reads comes from. Only a `file` can be written: a missing
 * default file reads as empty and is created on the first write. */
export type ConfigSource =
	| {
			readonly kind: "inline";
			readonly document?: ConfigDocument;
			readonly error?: string;
	  }
	| {
			readonly kind: "file";
			readonly path: string;
			readonly document: ConfigDocument;
	  }
	| {
			readonly kind: "unreadable";
			readonly path: string;
			readonly error: string;
	  };

export interface OwnedSettings {
	readonly "storage.root_path": string;
	readonly "storage.warehouse_kind": "GIT" | "NON_VERSIONED";
	readonly "storage.warehouse_settings.git_path": string | undefined;
	readonly "compute.solve_memory_fraction": number;
	readonly "compute.solve_memory_limit_bytes": number | undefined;
	readonly "compute.solve_memory_unlimited": boolean;
	readonly "durable.worker_concurrency": number;
	readonly "durable.max_attempts": number;
	readonly "durable.backoff_seconds": number;
	readonly "durable.backoff_rate": number;
	/** `null` turns file logging off. Left out, the backend logs under the storage root,
	 * or where a hand-set `logging.file.path` says. */
	readonly "logging.file": null | undefined;
	readonly "logging.file.level": string;
	readonly "telemetry.enabled": boolean;
	readonly "telemetry.endpoint": string | undefined;
	readonly "mcp.enabled": boolean;
	readonly "mcp.allow_deletes": boolean;
	/** `null` is the document's own, which the backend refuses. */
	readonly "gurobi.package_path": string | null | undefined;
	readonly "gurobi.licence_file": string | null | undefined;
}

export type OwnedKey = keyof OwnedSettings;

export const DEFAULT_SETTINGS: OwnedSettings = {
	"storage.root_path": DEFAULT_ROOT,
	"storage.warehouse_kind": "GIT",
	"storage.warehouse_settings.git_path": undefined,
	"compute.solve_memory_fraction": 0.8,
	"compute.solve_memory_limit_bytes": undefined,
	"compute.solve_memory_unlimited": true,
	"durable.worker_concurrency": 1,
	"durable.max_attempts": 3,
	"durable.backoff_seconds": 2,
	"durable.backoff_rate": 2,
	"logging.file": undefined,
	"logging.file.level": "INFO",
	"telemetry.enabled": false,
	"telemetry.endpoint": undefined,
	"mcp.enabled": false,
	"mcp.allow_deletes": false,
	"gurobi.package_path": undefined,
	"gurobi.licence_file": undefined,
};

const OWNED_KEYS = Object.keys(DEFAULT_SETTINGS) as OwnedKey[];
// The backend reads a missing `storage.warehouse_kind` as GIT only when git is
// installed, and otherwise falls back to NON_VERSIONED; a written GIT never falls back.
// A missing no limit reads as `readOwnedSettings` derives it, not as its default.
// A written `mcp.enabled: false` keeps the `mcp` section when AI agents are turned off.
const WRITTEN_AT_DEFAULT: ReadonlySet<OwnedKey> = new Set([
	"storage.warehouse_kind",
	"compute.solve_memory_unlimited",
	"mcp.enabled",
]);
const MEMORY_DERIVED_FROM: readonly OwnedKey[] = [
	"durable.worker_concurrency",
	"compute.solve_memory_fraction",
	"compute.solve_memory_limit_bytes",
];
// The backend refuses a null for these, so a read keeps it for Save to repair.
const STRICT_BOOLEANS: ReadonlySet<OwnedKey> = new Set([
	"mcp.enabled",
	"mcp.allow_deletes",
]);
// The backend's own defaults are two solves, each with a share of memory.
const LAID_OVER_BACKEND: readonly OwnedKey[] = [
	"durable.worker_concurrency",
	"compute.solve_memory_unlimited",
];

export interface Machine {
	readonly cpus: number;
	readonly memoryBytes: number;
}

export interface SolveMemory {
	readonly solveBytes: number;
	readonly queryBytes: number;
	/** The solves and the measures backfill together may use more than 80% of the memory. */
	readonly overcommitted: boolean;
}

/** `TZ_PS_CONDUCTOR_CONFIG` is inline when it parses as JSON, and otherwise a path. */
export function readConfigSource(
	env: NodeJS.ProcessEnv,
	home: string,
): ConfigSource {
	const raw = env[CONFIG_VARIABLE];
	if (raw !== undefined) {
		let inline: unknown;
		try {
			inline = JSON.parse(raw);
		} catch {
			return readFile(expandHome(raw, home));
		}
		const error = findShapeError(inline);
		return error === undefined
			? {
					kind: "inline",
					document: moveRetiredKeys(inline as ConfigDocument),
				}
			: { kind: "inline", error };
	}
	const file = path.join(expandHome(DEFAULT_ROOT, home), DEFAULT_CONFIG_FILE);
	return existsSync(file)
		? readFile(file)
		: { kind: "file", path: file, document: {} };
}

/** Writes the file back once `moveRetiredKeys` changes it, so the backend run from a shell
 * reads the new shape. Remove with `moveRetiredKeys` on or after 2027-02-11 (issue #1850). */
export function saveMovedConfigFile(
	env: NodeJS.ProcessEnv,
	home: string,
): void {
	const source = readConfigSource(env, home);
	if (source.kind !== "file" || !existsSync(source.path)) {
		return;
	}
	if (!isDeepStrictEqual(readStoredDocument(source.path), source.document)) {
		writeConfigDocument(source.path, source.document);
	}
}

function readFile(file: string): ConfigSource {
	let document: unknown;
	try {
		document = readStoredDocument(file);
	} catch (error) {
		return { kind: "unreadable", path: file, error: (error as Error).message };
	}
	const error = findShapeError(document);
	return error === undefined
		? {
				kind: "file",
				path: file,
				document: moveRetiredKeys(document as ConfigDocument),
			}
		: { kind: "unreadable", path: file, error };
}

/** The new place wins when the document holds both. A `warehouse_settings` that is not an
 * object, or a git path beside a kind other than GIT, is left for the backend to report. */
export function moveRetiredKeys(document: ConfigDocument): ConfigDocument {
	const moved = structuredClone(document);
	const storage = moved.storage;
	if (!isMapping(storage) || !Object.hasOwn(storage, "git_path")) {
		return moved;
	}
	const settings = storage.warehouse_settings;
	if (settings !== undefined && !isMapping(settings)) {
		return moved;
	}
	const gitPath = storage.git_path;
	if (gitPath === null) {
		delete storage.git_path;
		return moved;
	}
	if (
		storage.warehouse_kind !== undefined &&
		storage.warehouse_kind !== "GIT"
	) {
		return moved;
	}
	delete storage.git_path;
	storage.warehouse_settings = { git_path: gitPath, ...settings };
	return moved;
}

function readStoredDocument(file: string): unknown {
	const text = readFileSync(file, "utf8");
	return text.trim() === "" ? {} : JSON.parse(text);
}

function findShapeError(document: unknown): string | undefined {
	if (!isMapping(document)) {
		return "The config document must be a JSON object";
	}
	const section = MAPPING_SECTIONS.find(
		(name) => document[name] !== undefined && !isMapping(document[name]),
	);
	return section === undefined
		? undefined
		: `"${section}" in the config document must be a JSON object`;
}

/** Values are the document's own, unchecked: `validateSettings` checks them. */
export function readOwnedSettings(document: ConfigDocument): OwnedSettings {
	const settings: Record<string, unknown> = {};
	for (const key of OWNED_KEYS) {
		const value = readAt(document, key.split("."));
		if (
			(key === "mcp.enabled" || key === "mcp.allow_deletes") &&
			value === null
		) {
			settings[key] = null;
			continue;
		}
		settings[key] =
			value === null && STRICT_BOOLEANS.has(key)
				? null
				: key === "logging.file" || isGurobiKey(key)
					? value === null
						? null
						: key === "logging.file"
							? undefined
							: (value ?? undefined)
					: (value ?? DEFAULT_SETTINGS[key]);
	}
	if (readAt(document, ["compute", "solve_memory_unlimited"]) == null) {
		settings["compute.solve_memory_unlimited"] =
			readAt(document, ["compute", "solve_memory_limit_bytes"]) == null &&
			readAt(document, ["compute", "solve_memory_fraction"]) == null &&
			settings["durable.worker_concurrency"] === 1;
	}
	return settings as unknown as OwnedSettings;
}

/** The document the backend is given: the app's defaults written where it has none. */
export function withAppDefaults(document: ConfigDocument): ConfigDocument {
	const settings = readOwnedSettings(document);
	const filled = structuredClone(document);
	for (const key of LAID_OVER_BACKEND) {
		const keys = key.split(".");
		const section = readAt(filled, keys.slice(0, -1));
		if (
			section === undefined ||
			(isMapping(section) && section[keys.at(-1) as string] == null)
		) {
			writeAt(filled, keys, settings[key]);
		}
	}
	return filled;
}

/** Only the keys in `changes` are touched, so one the user left alone keeps what the
 * document says, even its default. A change back to the default removes the key, except
 * for the version history's kind and no limit. A share of memory that the document
 * leaves to be derived is written once a change could derive no limit from it. */
export function applyChanges(
	document: ConfigDocument,
	changes: Partial<OwnedSettings>,
): ConfigDocument {
	const changed = structuredClone(document);
	if (
		!Object.hasOwn(changes, "compute.solve_memory_unlimited") &&
		MEMORY_DERIVED_FROM.some((key) => Object.hasOwn(changes, key)) &&
		readAt(document, ["compute", "solve_memory_unlimited"]) == null &&
		!readOwnedSettings(document)["compute.solve_memory_unlimited"]
	) {
		writeAt(changed, ["compute", "solve_memory_unlimited"], false);
	}
	for (const key of OWNED_KEYS) {
		if (!Object.hasOwn(changes, key)) {
			continue;
		}
		if (
			key === "logging.file.level" &&
			readAt(changed, ["logging", "file"]) === null
		) {
			continue;
		}
		const value = changes[key];
		if (value === DEFAULT_SETTINGS[key] && !WRITTEN_AT_DEFAULT.has(key)) {
			removeAt(changed, key.split("."));
		} else {
			writeAt(changed, key.split("."), value);
		}
	}
	if (changes["storage.warehouse_kind"] === "NON_VERSIONED") {
		removeAt(changed, ["storage", "warehouse_settings"]);
	}
	return changed;
}

/** Written beside the file, then renamed over it, so a crash never leaves half of it. */
export function writeFileAtomically(file: string, data: string | Buffer): void {
	mkdirSync(path.dirname(file), { recursive: true });
	const partial = `${file}.${process.pid}.tmp`;
	writeFileSync(partial, data);
	renameSync(partial, file);
}

/** The formatting of the old file is not kept. */
export function writeConfigDocument(
	file: string,
	document: ConfigDocument,
): void {
	writeFileAtomically(file, `${JSON.stringify(document, null, 2)}\n`);
}

/** What a memory check reads: the machine, and the settings that decide how many
 * processes share it. */
export interface MemoryPlan {
	readonly memoryBytes: number;
	readonly solves: number;
	/** The measures job's own limit, from the document. Left out, the job takes the
	 * backend's default. */
	readonly measuresBytes?: number;
}

/** The backend's rule for a solve's default limits, which a test on each side pins to
 * the same machines. */
export function calculateSolveMemory(
	plan: MemoryPlan,
	fraction: number,
): SolveMemory {
	const budget = Math.floor(fraction * plan.memoryBytes);
	const floor = Math.min(
		SOLVE_LIMIT_FLOOR_BYTES,
		Math.floor(SHARE_OF_MEMORY_FOR_SOLVES * plan.memoryBytes),
	);
	const solveBytes = Math.max(
		Math.floor(budget / (plan.solves + MEASURES_BACKFILL_PROCESSES)),
		floor,
	);
	return {
		solveBytes,
		queryBytes: Math.min(
			MAXIMUM_QUERY_LIMIT_BYTES,
			Math.floor(solveBytes / QUERY_LIMITS_PER_SOLVE_LIMIT),
		),
		overcommitted: isOvercommitted(plan, solveBytes),
	};
}

/** The solves and the measures backfill together may use more than 80% of the memory.
 * The backfill's one process takes the larger of the two limits, because it takes the
 * measures limit and an export in the same slot takes the solve limit. */
export function isOvercommitted(plan: MemoryPlan, solveBytes: number): boolean {
	const backfillBytes =
		MEASURES_BACKFILL_PROCESSES *
		Math.max(
			solveBytes,
			plan.measuresBytes ?? calculateMeasuresMemory(plan.memoryBytes),
		);
	return (
		plan.solves * solveBytes + backfillBytes >
		SHARE_OF_MEMORY_FOR_SOLVES * plan.memoryBytes
	);
}

/** The backend's default measures limit, which the backfill's process takes in place of
 * the solve limit. */
export function calculateMeasuresMemory(memoryBytes: number): number {
	return Math.min(
		DEFAULT_MEASURES_LIMIT_BYTES,
		Math.floor(SHARE_OF_MEMORY_FOR_SOLVES * memoryBytes),
	);
}

/** The measures job's limit as the document sets it, which no setting of the window
 * owns. */
export function findMeasuresLimit(
	document: ConfigDocument,
): number | undefined {
	const value = readAt(document, ["compute", "measures_memory_limit_bytes"]);
	return typeof value === "number" ? value : undefined;
}

/** The range "Solves at once" takes (decision 19). The backend takes any count from 1, so
 * only a count the user changes is held to the CPU count. */
export function describeSolvesRange(machine: Machine): string {
	return `Use 1 to ${machine.cpus}, the number of processors`;
}

/** The rules of the backend's models for each owned key, as a message per key that
 * breaks one. The folder is checked apart, by `checkStorageFolder`, and the CPU count by
 * the caller. */
export function validateSettings(
	settings: OwnedSettings,
	machine: Machine,
	platform: NodeJS.Platform = process.platform,
): Partial<Record<OwnedKey, string>> {
	const errors: Partial<Record<OwnedKey, string>> = {};
	const fraction = settings["compute.solve_memory_fraction"];
	if (!isNumberIn(fraction, 0.1, 0.95)) {
		errors["compute.solve_memory_fraction"] = "Use 10% to 95%";
	}
	const limit = settings["compute.solve_memory_limit_bytes"];
	if (
		limit !== undefined &&
		!isIntegerFrom(limit, QUERY_LIMITS_PER_SOLVE_LIMIT)
	) {
		errors["compute.solve_memory_limit_bytes"] = "Use a whole number of bytes";
	}
	const unlimited = settings["compute.solve_memory_unlimited"] === true;
	if (typeof settings["compute.solve_memory_unlimited"] !== "boolean") {
		errors["compute.solve_memory_unlimited"] = "Use true or false";
	} else if (unlimited && limit !== undefined) {
		errors["compute.solve_memory_unlimited"] =
			"The config file also sets a limit per solve";
	}
	const solves = settings["durable.worker_concurrency"];
	if (unlimited && limit === undefined && isIntegerFrom(solves, 2)) {
		errors["compute.solve_memory_unlimited"] =
			"No limit needs one solve at a time";
	}
	if (!isIntegerFrom(solves, 1)) {
		errors["durable.worker_concurrency"] = describeSolvesRange(machine);
	} else if (
		limit === undefined &&
		!unlimited &&
		errors["compute.solve_memory_fraction"] === undefined &&
		calculateSolveMemory({ memoryBytes: machine.memoryBytes, solves }, fraction)
			.solveBytes < SMALLEST_SOLVE_LIMIT_BYTES
	) {
		errors["durable.worker_concurrency"] =
			"Each solve would get less than 256 MB. Use fewer solves or more memory.";
	}
	if (!isIntegerFrom(settings["durable.max_attempts"], 1)) {
		errors["durable.max_attempts"] = "Use a whole number, at least 1";
	}
	if (!isNumberIn(settings["durable.backoff_seconds"], 0, Infinity)) {
		errors["durable.backoff_seconds"] = "Use 0 or more";
	}
	if (!isNumberIn(settings["durable.backoff_rate"], 1, Infinity)) {
		errors["durable.backoff_rate"] = "Use 1 or more";
	}
	const level = settings["logging.file.level"];
	if (typeof level !== "string" || !LOG_LEVELS.has(level.toUpperCase())) {
		errors["logging.file.level"] = "Not a log level";
	}
	const endpoint = settings["telemetry.endpoint"];
	const endpointError =
		endpoint === undefined ? undefined : checkEndpoint(endpoint);
	if (endpointError !== undefined) {
		errors["telemetry.endpoint"] = endpointError;
	}
	if (settings["telemetry.enabled"] === true && endpoint === undefined) {
		errors["telemetry.enabled"] = "Set an endpoint under Advanced first";
	}
	if (typeof settings["mcp.enabled"] !== "boolean") {
		errors["mcp.enabled"] = "Use true or false";
	}
	if (typeof settings["mcp.allow_deletes"] !== "boolean") {
		errors["mcp.allow_deletes"] = "Use true or false";
	}
	if (
		settings["storage.warehouse_settings.git_path"] !== undefined &&
		settings["storage.warehouse_kind"] !== "GIT"
	) {
		errors["storage.warehouse_settings.git_path"] =
			"Used only with version history on";
	}
	for (const key of GUROBI_KEYS) {
		const error = checkGurobiPath(settings, key, platform);
		if (error !== undefined) {
			errors[key] = error;
		}
	}
	return errors;
}

const GUROBI_KEYS = ["gurobi.package_path", "gurobi.licence_file"] as const;

function isGurobiKey(key: OwnedKey): key is (typeof GUROBI_KEYS)[number] {
	return (GUROBI_KEYS as readonly string[]).includes(key);
}

/** The backend refuses one key without the other, a null, and a path that is not
 * absolute once `~` is expanded. Python's rules differ by platform: on Windows `\foo` has
 * no drive, so it is not absolute, and `~\` expands. */
function checkGurobiPath(
	settings: OwnedSettings,
	key: (typeof GUROBI_KEYS)[number],
	platform: NodeJS.Platform,
): string | undefined {
	const value = settings[key];
	const other =
		settings[GUROBI_KEYS.find((name) => name !== key) as typeof key];
	if (value === undefined) {
		return other === undefined
			? undefined
			: key === "gurobi.package_path"
				? "Set the Gurobi folder too, or remove the licence file"
				: "Set the licence file too, or remove the Gurobi folder";
	}
	return typeof value === "string" &&
		!value.includes("\0") &&
		isAbsoluteConfigPath(value, platform)
		? undefined
		: "Use an absolute path";
}

function isAbsoluteConfigPath(
	value: string,
	platform: NodeJS.Platform,
): boolean {
	if (platform === "win32") {
		return (
			/^~([\\/]|$)/.test(value) ||
			/^[A-Za-z]:[\\/]/.test(value) ||
			/^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(value)
		);
	}
	return value.startsWith("/") || value === "~" || value.startsWith("~/");
}

/** Never repeats the endpoint, which can carry a password. */
function checkEndpoint(endpoint: unknown): string | undefined {
	let url: URL;
	try {
		url = new URL(String(endpoint));
	} catch {
		return "Not a URL";
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return "Use an http or https URL";
	}
	if (url.username !== "" || url.password !== "") {
		return "Put credentials in OTEL_EXPORTER_OTLP_HEADERS, not the URL";
	}
	if (url.search !== "" || url.hash !== "") {
		return "Leave out the query string and fragment";
	}
	return undefined;
}

/** That `file` is a file this process may run. */
export function isProgram(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

/** That `folder` exists or can be created, can be written to, and does not nest with
 * `previous`. A lock another Conductor holds is not checked: the rollback catches it. */
export function checkStorageFolder(
	folder: string,
	previous: string,
	home: string,
): string | undefined {
	const target = path.resolve(expandHome(folder, home));
	const old = path.resolve(expandHome(previous, home));
	if (target !== old && (isInside(target, old) || isInside(old, target))) {
		return target.startsWith(old)
			? "This folder is inside the current one"
			: "The current folder is inside this one";
	}
	let existing = target;
	while (!existsSync(existing)) {
		const parent = path.dirname(existing);
		if (parent === existing) {
			return "This folder cannot be created";
		}
		existing = parent;
	}
	try {
		if (!statSync(existing).isDirectory()) {
			return existing === target
				? "This is a file, not a folder"
				: "This folder cannot be created";
		}
		accessSync(existing, constants.W_OK);
	} catch {
		return existing === target
			? "This folder cannot be written to"
			: "This folder cannot be created";
	}
	return undefined;
}

function isInside(child: string, parent: string): boolean {
	const relative = path.relative(parent, child);
	return (
		relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
	);
}

function isNumberIn(
	value: unknown,
	low: number,
	high: number,
): value is number {
	return typeof value === "number" && value >= low && value <= high;
}

function isIntegerFrom(value: unknown, low: number): value is number {
	return Number.isInteger(value) && (value as number) >= low;
}

function readAt(document: ConfigDocument, keys: readonly string[]): unknown {
	let value: unknown = document;
	for (const key of keys) {
		if (!isMapping(value)) {
			return undefined;
		}
		value = value[key];
	}
	return value;
}

/** A section in the way that is not a mapping, such as `"file": null`, is replaced. */
function writeAt(
	document: ConfigDocument,
	keys: readonly string[],
	value: unknown,
): void {
	let section = document;
	for (const key of keys.slice(0, -1)) {
		if (!isMapping(section[key])) {
			section[key] = {};
		}
		section = section[key] as ConfigDocument;
	}
	section[keys.at(-1) as string] = value;
}

/** Removes the sections the removal leaves empty too. */
function removeAt(document: ConfigDocument, keys: readonly string[]): void {
	const [key, ...rest] = keys;
	if (key === undefined) {
		return;
	}
	if (rest.length === 0) {
		delete document[key];
		return;
	}
	const section = document[key];
	if (!isMapping(section)) {
		return;
	}
	removeAt(section, rest);
	if (Object.keys(section).length === 0) {
		delete document[key];
	}
}

export function isMapping(value: unknown): value is ConfigDocument {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `~\` expands too on Windows, as Python's `expanduser` does. */
export function expandHome(
	value: string,
	home: string,
	platform: NodeJS.Platform = process.platform,
): string {
	const windows = platform === "win32";
	return value === "~" ||
		value.startsWith("~/") ||
		(windows && value.startsWith("~\\"))
		? (windows ? path.win32 : path.posix).join(home, value.slice(1))
		: value;
}
