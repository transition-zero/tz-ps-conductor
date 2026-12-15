import { plural, t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type {
	ComponentBody,
	ComponentTypeDescription,
	ComponentTypeSummary,
} from "@tz-ps-conductor/sdk/generated/model";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model/capabilities";
import { ListAllNetworksSort } from "@tz-ps-conductor/sdk/generated/model/listAllNetworksSort";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { NetworkSummaryStatus } from "@tz-ps-conductor/sdk/generated/model/networkSummaryStatus";
import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model/runStatus";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { nameInUse, nextNewName } from "@/features/forms/names";
import { NETWORKS_PAGE_SIZE, SEEDED_AT } from "@/features/networks/constants";
import { HOUR, labelInstant } from "@/features/networks/time-axis/timesteps";
import type { QueuedFile } from "@/features/networks/use-import-queue";
import { pageNumber, searchText } from "@/features/projects/utils";
import { i18n } from "@/i18n";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { resetPath, updateListItems } from "@/lib/query-client";
import { toast } from "@/ui/toast";

export function resetNetworkPath(
	queryClient: QueryClient,
	address: { project: string; name: string },
) {
	void resetPath(
		queryClient,
		getGetNetworkQueryKey(address.project, address.name)[0],
	);
}

/**
 * Answers the read the page that opens next makes, so that page waits on nothing.
 * `resetNetworkPath` drops this seed, so call that first. The seed is stale, so the
 * page reads the network again behind what it draws: an import carries the version it
 * wrote, which a save in another tab leaves behind.
 */
/** Call this after a rename this tab made, before the caller invalidates. */
export async function renameInLists(
	queryClient: QueryClient,
	{ project, from, to }: { project: string; from: string; to: string },
) {
	const paths = [
		getListAllNetworksQueryKey()[0],
		getListNetworksQueryKey(project)[0],
	];
	const write = () => {
		for (const path of paths)
			updateListItems<NetworkSummary>(queryClient, path, (item) =>
				item.project === project && item.name === from
					? { ...item, name: to }
					: item,
			);
	};
	// Write first: a cancel answers a read in flight with the state it finds, so a read
	// cancelled after the write answers the new name instead of the old one.
	write();
	await Promise.all(
		paths.map((path) => queryClient.cancelQueries({ queryKey: [path] })),
	);
	// Write again: a read the cancel is too late for holds the old name, and writes it
	// after the first write.
	write();
}

export function seedCachedNetwork(queryClient: QueryClient, network: Network) {
	queryClient.setQueryData(
		getGetNetworkQueryKey(network.project, network.name),
		network,
		{ updatedAt: SEEDED_AT },
	);
}

export function networkOverviewQueryOptions(
	project: string,
	name: string,
	version?: string,
) {
	return getGetNetworkQueryOptions(
		project,
		name,
		version === undefined ? undefined : { version },
	);
}

export function componentRows(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	all = false,
): { token: string; glyph: string; count: number }[] {
	return [...declared]
		.sort((a, b) => a.display.rank - b.display.rank)
		.filter(
			({ url_token, display: { visibility } }) =>
				all ||
				visibility === "always" ||
				(visibility === "when_present" && (counts[url_token] ?? 0) > 0),
		)
		.map(({ url_token, display }) => ({
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
		}));
}

// A url token is already the plural: `tech_nodes` -> `Tech nodes`.
function tokenLabel(token: string): string {
	const words = token.replaceAll("_", " ");
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function typeLabel(token: string): string {
	const known: Record<string, string> = {
		buses: t`Buses`,
		lines: t`Lines`,
		links: t`Links`,
		transformers: t`Transformers`,
		generators: t`Generators`,
		loads: t`Loads`,
		storage_units: t`Storage units`,
		stores: t`Stores`,
		nodes: t`Nodes`,
		techs: t`Techs`,
		tech_nodes: t`Tech nodes`,
		shunt_impedances: t`Shunt impedances`,
		line_types: t`Line types`,
		processes: t`Processes`,
		transformer_types: t`Transformer types`,
		carriers: t`Carriers`,
		global_constraints: t`Global constraints`,
		custom_constraints: t`Custom constraints`,
		shapes: t`Shapes`,
		globals: t`Globals`,
	};
	return known[token] ?? tokenLabel(token);
}

/** A component type's plural in lower case, as "generators", from the framework's types. */
export function typePlural(
	types: readonly ComponentTypeSummary[],
	type: string,
): string {
	const token = types.find(
		({ component_type }) => component_type === type,
	)?.url_token;
	return token ? typeNoun(token) : type.toLocaleLowerCase();
}

// One of a type, for a count of one; undefined for a type it does not know.
export function typeSingularLabel(token: string): string | undefined {
	const known: Record<string, string> = {
		buses: t`Bus`,
		lines: t`Line`,
		links: t`Link`,
		transformers: t`Transformer`,
		generators: t`Generator`,
		loads: t`Load`,
		storage_units: t`Storage unit`,
		stores: t`Store`,
		nodes: t`Node`,
		techs: t`Tech`,
		tech_nodes: t`Tech node`,
		shunt_impedances: t`Shunt impedance`,
		line_types: t`Line type`,
		processes: t`Process`,
		transformer_types: t`Transformer type`,
		carriers: t`Carrier`,
		global_constraints: t`Global constraint`,
		custom_constraints: t`Custom constraint`,
		shapes: t`Shape`,
		globals: t`Global`,
	};
	return known[token];
}

// A type's name as it reads inside a sentence, "Only 2 generators", which each language
// cases for itself; a url token is already the plural.
export function typeNoun(token: string): string {
	const known: Record<string, string> = {
		buses: t({
			message: "buses",
			context: "a component type inside a sentence",
		}),
		lines: t({
			message: "lines",
			context: "a component type inside a sentence",
		}),
		links: t({
			message: "links",
			context: "a component type inside a sentence",
		}),
		transformers: t({
			message: "transformers",
			context: "a component type inside a sentence",
		}),
		generators: t({
			message: "generators",
			context: "a component type inside a sentence",
		}),
		loads: t({
			message: "loads",
			context: "a component type inside a sentence",
		}),
		storage_units: t({
			message: "storage units",
			context: "a component type inside a sentence",
		}),
		stores: t({
			message: "stores",
			context: "a component type inside a sentence",
		}),
		nodes: t({
			message: "nodes",
			context: "a component type inside a sentence",
		}),
		techs: t({
			message: "techs",
			context: "a component type inside a sentence",
		}),
		tech_nodes: t({
			message: "tech nodes",
			context: "a component type inside a sentence",
		}),
		shunt_impedances: t({
			message: "shunt impedances",
			context: "a component type inside a sentence",
		}),
		line_types: t({
			message: "line types",
			context: "a component type inside a sentence",
		}),
		processes: t({
			message: "processes",
			context: "a component type inside a sentence",
		}),
		transformer_types: t({
			message: "transformer types",
			context: "a component type inside a sentence",
		}),
		carriers: t({
			message: "carriers",
			context: "a component type inside a sentence",
		}),
		global_constraints: t({
			message: "global constraints",
			context: "a component type inside a sentence",
		}),
		custom_constraints: t({
			message: "custom constraints",
			context: "a component type inside a sentence",
		}),
		shapes: t({
			message: "shapes",
			context: "a component type inside a sentence",
		}),
		globals: t({
			message: "globals",
			context: "a component type inside a sentence",
		}),
	};
	return known[token] ?? token.replaceAll("_", " ");
}

// One component of a type as it reads inside a sentence, "Delete 1 generator"; undefined
// for a type it does not know.
export function typeNounOne(token: string): string | undefined {
	const known: Record<string, string> = {
		buses: t({
			message: "bus",
			context: "a single component of a type, inside a sentence",
		}),
		lines: t({
			message: "line",
			context: "a single component of a type, inside a sentence",
		}),
		links: t({
			message: "link",
			context: "a single component of a type, inside a sentence",
		}),
		transformers: t({
			message: "transformer",
			context: "a single component of a type, inside a sentence",
		}),
		generators: t({
			message: "generator",
			context: "a single component of a type, inside a sentence",
		}),
		loads: t({
			message: "load",
			context: "a single component of a type, inside a sentence",
		}),
		storage_units: t({
			message: "storage unit",
			context: "a single component of a type, inside a sentence",
		}),
		stores: t({
			message: "store",
			context: "a single component of a type, inside a sentence",
		}),
		nodes: t({
			message: "node",
			context: "a single component of a type, inside a sentence",
		}),
		techs: t({
			message: "tech",
			context: "a single component of a type, inside a sentence",
		}),
		tech_nodes: t({
			message: "tech node",
			context: "a single component of a type, inside a sentence",
		}),
		shunt_impedances: t({
			message: "shunt impedance",
			context: "a single component of a type, inside a sentence",
		}),
		line_types: t({
			message: "line type",
			context: "a single component of a type, inside a sentence",
		}),
		processes: t({
			message: "process",
			context: "a single component of a type, inside a sentence",
		}),
		transformer_types: t({
			message: "transformer type",
			context: "a single component of a type, inside a sentence",
		}),
		carriers: t({
			message: "carrier",
			context: "a single component of a type, inside a sentence",
		}),
		global_constraints: t({
			message: "global constraint",
			context: "a single component of a type, inside a sentence",
		}),
		custom_constraints: t({
			message: "custom constraint",
			context: "a single component of a type, inside a sentence",
		}),
		shapes: t({
			message: "shape",
			context: "a single component of a type, inside a sentence",
		}),
		globals: t({
			message: "global",
			context: "a single component of a type, inside a sentence",
		}),
	};
	return known[token];
}

export function weightingLabel(name: string): string {
	const known: Record<string, string> = {
		objective: t({ message: "Objective", context: "snapshot weighting" }),
		generators: t({ message: "Generators", context: "snapshot weighting" }),
		stores: t({ message: "Stores", context: "snapshot weighting" }),
	};
	return known[name] ?? tokenLabel(name);
}

function shownNumber(value: number): string {
	const shown = i18n.number(value, { maximumFractionDigits: 6 });
	return shown === "-0" ? "0" : shown;
}

// Compared as they read, so values that differ past the shown digits are one value.
export function describeWeighting(values: readonly number[]): string {
	const distinct = new Set(values.map(shownNumber));
	const [only] = distinct;
	if (distinct.size === 1 && only !== undefined)
		return t`${only} at every snapshot`;
	let least = Number.POSITIVE_INFINITY;
	let most = Number.NEGATIVE_INFINITY;
	for (const value of values) {
		least = Math.min(least, value);
		most = Math.max(most, value);
	}
	const from = shownNumber(least);
	const to = shownNumber(most);
	return t`${from} to ${to}, ${plural(distinct.size, { one: "# value", other: "# values" })}`;
}

export function isSameWeighting(
	left: readonly number[],
	right: readonly number[],
): boolean {
	return (
		left.length === right.length &&
		left.every(
			(value, at) =>
				shownNumber(value) === shownNumber(right[at] ?? Number.NaN),
		)
	);
}

export function weightingProblem(text: string): string | undefined {
	if (text.trim() === "") return undefined;
	const value = Number(text);
	return Number.isFinite(value) && value >= 0
		? undefined
		: t`Enter a number of 0 or more.`;
}

// PyPSA's set_snapshots(weightings_from_timedelta=True): the hours to the next
// snapshot, and the last repeats the one before it.
export function weightingsFromSpacing(
	labels: readonly string[],
): { hours: number[] } | { problem: string } {
	const times = labels.map(labelInstant);
	if (!times.every((time): time is number => time !== undefined))
		return {
			problem: t`The snapshots must be dates and times to set weightings from their spacing.`,
		};
	if (times.length < 2)
		return {
			problem: t`The axis needs at least 2 snapshots to set weightings from their spacing.`,
		};
	const hours = times
		.slice(1)
		.map((time, index) => (time - (times[index] ?? time)) / HOUR);
	if (hours.some((each) => each <= 0))
		return {
			problem: t`The snapshots must be in increasing time order to set weightings from their spacing.`,
		};
	return { hours: [...hours, hours[hours.length - 1] ?? 1] };
}

const DRAWN_ORDER = ["objective", "stores", "generators"];

export function weightingNames(
	weightings: Readonly<Record<string, unknown>>,
): string[] {
	return [
		...DRAWN_ORDER.filter((each) => each in weightings),
		...Object.keys(weightings).filter((each) => !DRAWN_ORDER.includes(each)),
	];
}

export function matchesSpacing(
	values: readonly number[],
	hours: readonly number[],
): boolean {
	return (
		values.length === hours.length &&
		values.every((value, at) => {
			const step = hours[at] ?? Number.NaN;
			return (
				Math.abs(value - step) <=
				1e-9 * Math.max(Math.abs(value), Math.abs(step))
			);
		})
	);
}

export function ifMatch(version: string | undefined): Record<string, string> {
	return version === undefined ? {} : { "If-Match": `"${version}"` };
}

/**
 * The place one import message is about, empty when it names none. A component name
 * can hold a dot, so the place quotes the name rather than joining the fields with
 * dots.
 */
export function buildPlace({
	component_type,
	name,
	attribute,
}: LocatedMessage): string {
	const quoted = name === null ? null : `'${name}'`;
	return [component_type, quoted, attribute]
		.filter((part) => part !== null)
		.join(" ");
}

export type DialogRefusal =
	| { stale: true; detail?: string }
	| { stale: false; detail: string };

export function isStale(error: unknown): boolean {
	const type = problemOf(error)?.type;
	return (
		(error instanceof ApiError && error.status === 412) ||
		type === "/problems/precondition-failed" ||
		type === "/problems/version-conflict"
	);
}

export function refusalOf(error: unknown, fallback: string): DialogRefusal {
	return isStale(error)
		? { stale: true }
		: { stale: false, detail: problemOf(error)?.detail ?? fallback };
}

// A stale notice keeps Reload until Reload succeeds: a later refusal shows beside it.
export function refusalAfter(
	shown: DialogRefusal | undefined,
	next: DialogRefusal | undefined,
): DialogRefusal | undefined {
	if (!shown?.stale) return next;
	return { stale: true, detail: next?.detail };
}

// The file-backed warehouse keeps only the latest version, so a read pinned to a
// version retired since the dialog opened answers 404 version-not-found.
export function isRetired(error: unknown): boolean {
	return problemOf(error)?.type === "/problems/version-not-found";
}

export function isGone(error: unknown): boolean {
	return isApiNotFound(error) && !isRetired(error);
}

export type FieldDefaults = Readonly<Record<string, unknown>>;

export function typeDefaults(
	description: ComponentTypeDescription | undefined,
): FieldDefaults {
	return Object.fromEntries(
		(description?.fields ?? []).map((field) => [field.name, field.default]),
	);
}

export function fieldValue(
	component: ComponentBody,
	defaults: FieldDefaults,
	name: string,
): unknown {
	const own = component[name];
	return own === "" || own == null ? defaults[name] : own;
}

const NOT_A_COLOUR = new Set([
	"transparent",
	"currentcolor",
	"inherit",
	"initial",
	"unset",
	"revert",
	"revert-layer",
]);

/** A value that is a CSS colour one can see, trimmed; undefined for anything else. */
export function cssColour(value: unknown): string | undefined {
	const shown = typeof value === "string" ? value.trim() : "";
	return shown !== "" &&
		!NOT_A_COLOUR.has(shown.toLowerCase()) &&
		CSS.supports("color", shown)
		? shown
		: undefined;
}

// The design's display colour (D216): 85% saturation, and a light colour 4% darker.
export function calmColour(colour: string): string {
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
	if (match?.[1] === undefined) return colour;
	const hex = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
	const [r, g, b] = [0, 2, 4].map(
		(at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255,
	) as [number, number, number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const range = max - min;
	let light = (max + min) / 2;
	let saturation =
		range === 0
			? 0
			: light > 0.5
				? range / (2 - max - min)
				: range / (max + min);
	let hue = 0;
	if (range !== 0)
		hue =
			max === r
				? (g - b) / range + (g < b ? 6 : 0)
				: max === g
					? (b - r) / range + 2
					: (r - g) / range + 4;
	hue /= 6;
	saturation *= 0.85;
	if (light > 0.55) light -= 0.04;
	const q =
		light < 0.5
			? light * (1 + saturation)
			: light + saturation - light * saturation;
	const p = 2 * light - q;
	const channel = (t: number) => {
		const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		if (u < 1 / 6) return p + (q - p) * 6 * u;
		if (u < 1 / 2) return q;
		if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
		return p;
	};
	return `#${[hue + 1 / 3, hue, hue - 1 / 3]
		.map((t) =>
			Math.round(channel(t) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

/**
 * What a network's "Last solve" reads: its latest run's status where it has a run,
 * otherwise what its current version holds. `results_without_a_run` is the one state
 * neither carries a word for: the version holds results that no run we can show
 * produced, as an import of a solved file leaves. A solve that ends infeasible or
 * invalid records a failed run, and only the version says which of the two it was, so
 * a failed run reads the version's word there.
 */
export type LastSolve =
	| RunStatus
	| NetworkSummaryStatus
	| "results_without_a_run";

export const readLastSolve = (network: NetworkSummary): LastSolve => {
	const run = network.latest_run_status;
	if (run === null || run === undefined) {
		return network.status === "succeeded"
			? "results_without_a_run"
			: network.status;
	}
	return run === "failed" &&
		(network.status === "infeasible" || network.status === "invalid")
		? network.status
		: run;
};

/**
 * Whether `readLastSolve` takes its word from the network's current version rather
 * than from a run, so the version's `updated_at` is the time of what the word names.
 * A run carries its own time, which a summary does not hold.
 */
export const isLastSolveOnTheVersion = (network: NetworkSummary): boolean => {
	const run = network.latest_run_status;
	if (run === null || run === undefined) return true;
	return (
		run === "failed" &&
		(network.status === "infeasible" || network.status === "invalid")
	);
};

/** Keeps the rows whose name contains `search` anywhere, in any case. */
export function filterByName<T extends { name: string }>(
	rows: readonly T[],
	search: string | undefined,
): T[] {
	const wanted = search?.toLowerCase();
	return wanted
		? rows.filter((row) => row.name.toLowerCase().includes(wanted))
		: [...rows];
}

export const lastUpdatedFirst = (
	a: { updated_at: string },
	b: { updated_at: string },
) => Date.parse(b.updated_at) - Date.parse(a.updated_at);

export type NetworksSearch = {
	search?: string;
	sort?: ListAllNetworksSort;
	page?: number;
};

export function validateNetworksSearch(
	search: Record<string, unknown>,
): NetworksSearch {
	return {
		search: searchText(search.search),
		sort: Object.values(ListAllNetworksSort).find(
			(value) => value === search.sort,
		),
		page: pageNumber(search.page, NETWORKS_PAGE_SIZE),
	};
}

export type ImportedCounts = {
	buses: number;
	lines: number;
	snapshots: number;
};

export const countsOf = (imported: NetworkImport): ImportedCounts | null =>
	imported.network
		? {
				buses: imported.network.component_counts?.buses ?? 0,
				lines: imported.network.component_counts?.lines ?? 0,
				snapshots: imported.network.timesteps?.length ?? 0,
			}
		: null;

export const isFinished = (status: NetworkImport["status"]) =>
	status !== "queued" && status !== "running";

/** The import format for a file in a framework; only the server knows which it reads. */
export function findImportFormat(
	capabilities: Capabilities | undefined,
	framework: string,
	fileName: string,
) {
	return capabilities?.network_files.formats?.find(
		(format) =>
			format.can_import &&
			format.framework.toLowerCase() === framework.toLowerCase() &&
			fileName.toLowerCase().endsWith(format.file_extension.toLowerCase()),
	);
}

export const fileSizeWords = (bytes: number) =>
	bytes > 1e6
		? t`${i18n.number(bytes / 1e6, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`
		: t`${i18n.number(Math.max(1, Math.round(bytes / 1e3)))} kB`;

// A name that is all extension, such as `.nc`, is its own stem: a network needs a name.
export const stemOf = (file: File) =>
	file.name.replace(/\.[^.]*$/, "").trim() || file.name.trim();

/** `base`, or the next numbered name after it when `names` holds it. */
export const freeName = (base: string, names: readonly string[]) =>
	nameInUse(base, names) === undefined ? base : nextNewName(base, names);

/** The network each row becomes: its fixed name, or its stem made free of the
 * project's names and the rows above it. */
export function queueNames(rows: QueuedFile[], held: readonly string[]) {
	const names: string[] = [];
	for (const row of rows) {
		const taken = [...held, ...names];
		names.push(row.name ?? freeName(stemOf(row.file), taken));
	}
	return names;
}

/** Toasts and returns true when any of `files` is not a `.nc`, so all are refused. */
export function refusesOtherFiles(files: File[]) {
	const other = files.find((file) => !file.name.toLowerCase().endsWith(".nc"));
	if (other === undefined) return false;
	const name = other.name;
	toast.add({
		title: plural(files.length, {
			one: "Couldn't import # file.",
			other: "Couldn't import # files.",
		}),
		description: t`${name} isn't a .nc file. Drop only .nc files.`,
		type: "error",
	});
	return true;
}

/** Which file of the queue is uploading, counting from 1. */
export const queuePosition = (rows: QueuedFile[]) =>
	Math.min(
		rows.filter((row) => row.status === "sent" || row.status === "refused")
			.length + 1,
		rows.length,
	);

export const exportableFormats = (
	capabilities: Capabilities,
	framework: string,
) =>
	capabilities.network_files.formats.filter(
		(format) =>
			format.can_export &&
			format.framework.toLowerCase() === framework.toLowerCase(),
	);

export function exportFailureWords({
	failure_reason,
	framework,
}: {
	failure_reason: NetworkExport["failure_reason"] | "export-not-found";
	framework: string;
}) {
	switch (failure_reason) {
		case "export-not-found":
			return t`The export is no longer on the server.`;
		case "network-file-unwritable":
			return t`${framework} could not write this network to a file.`;
		case "out-of-memory":
			return t`The export ran out of memory.`;
		case "project-not-found":
			return t`The project was deleted while the export waited.`;
		case "network-not-found":
			return t`The network was deleted or renamed while the export waited.`;
		case "version-not-found":
			return t`The version was deleted while the export waited.`;
		case "unknown-file-format":
			return t`The server can no longer write this format.`;
		case "dispatch-error":
			return t`The server could not start the export. Try again.`;
		default:
			return t`The export failed. The server log says why.`;
	}
}
