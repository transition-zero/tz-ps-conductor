import type { ExportFailureReason } from "@tz-ps-conductor/sdk/generated/model/exportFailureReason";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import { create } from "zustand";
import { KEEP_FINISHED_MS } from "@/features/networks/constants";
import { isFinished } from "@/features/networks/utils";

const STORAGE_KEY = "conductor.exports";

export type ExportEntry = Pick<
	NetworkExport,
	| "id"
	| "project"
	| "name"
	| "version_id"
	| "framework"
	| "format"
	| "file_name"
	| "status"
	| "has_file"
	| "submitted_at"
	| "started_at"
	| "finished_at"
> & {
	// "export-not-found" is stored by this client when the server stops knowing a running export.
	failure_reason: ExportFailureReason | "export-not-found" | null;
	title: string;
	version_number: number | null;
	saved: boolean;
	seenAt: string;
	failedPolls: number;
};

export type ExportLabels = Pick<ExportEntry, "title" | "version_number">;

const entryOf = (
	exported: NetworkExport,
	labels: ExportLabels,
	saved: boolean,
): ExportEntry => ({
	id: exported.id,
	project: exported.project,
	name: exported.name,
	version_id: exported.version_id,
	framework: exported.framework,
	format: exported.format,
	file_name: exported.file_name,
	status: exported.status,
	has_file: exported.has_file,
	submitted_at: exported.submitted_at,
	started_at: exported.started_at ?? null,
	finished_at: exported.finished_at ?? null,
	failure_reason: exported.failure_reason ?? null,
	title: labels.title,
	version_number: labels.version_number,
	saved,
	seenAt: new Date().toISOString(),
	failedPolls: 0,
});

// Drops what is unreadable and any finished entry older than a day; undefined where
// storage cannot be read, so memory stands in.
function readStored(now = Date.now()): ExportEntry[] | undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(entry): entry is ExportEntry =>
				typeof entry?.id === "string" &&
				typeof entry.status === "string" &&
				typeof entry.title === "string" &&
				!(
					isFinished(entry.status) &&
					now - Date.parse(entry.finished_at ?? entry.submitted_at) >
						KEEP_FINISHED_MS
				),
		);
	} catch {
		return undefined;
	}
}

// Set while the last write failed, so the stored list is behind this tab's memory.
let storedIsStale = false;

function writeStored(entries: ExportEntry[]) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
		storedIsStale = false;
	} catch {
		storedIsStale = true;
	}
}

// Memory only: a reload forgets which exports this tab started, so a restored row
// offers Download rather than saving the file unasked.
const started = new Set<string>();
export const rememberStarted = (id: string) => started.add(id);
export const startedHere = (id: string) => started.has(id);
/** True once for an export this tab started: the caller then handles how it ended. */
export const takeStarted = (id: string) => started.delete(id);

type ExportTray = {
	entries: ExportEntry[];
	track: (exported: NetworkExport, labels: ExportLabels) => void;
	update: (exported: NetworkExport) => void;
	pollFailed: (id: string) => void;
	markUnknown: (id: string) => void;
	markSaved: (id: string) => void;
	markGone: (id: string) => void;
	forget: (id: string) => void;
	clearFinished: () => void;
};

// Each change starts from the stored list, so a tab does not write back one it has
// not yet heard another tab change.
const latest = (entries: ExportEntry[]) =>
	(storedIsStale ? undefined : readStored()) ?? entries;

export const useExportTray = create<ExportTray>((set) => ({
	entries: readStored() ?? [],
	track: (exported, labels) =>
		set(({ entries }) => ({
			entries: [
				entryOf(exported, labels, false),
				...latest(entries).filter((entry) => entry.id !== exported.id),
			],
		})),
	update: (exported) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id !== exported.id ||
				// A late poll does not take back an end already stored, by a cancel or another tab.
				(isFinished(entry.status) && !isFinished(exported.status))
					? entry
					: entryOf(exported, entry, entry.saved),
			),
		})),
	pollFailed: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id === id
					? { ...entry, failedPolls: entry.failedPolls + 1 }
					: entry,
			),
		})),
	markUnknown: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id === id && !isFinished(entry.status)
					? {
							...entry,
							status: "failed",
							failure_reason: "export-not-found",
							finished_at: new Date().toISOString(),
						}
					: entry,
			),
		})),
	markSaved: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id === id ? { ...entry, saved: true } : entry,
			),
		})),
	markGone: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id === id ? { ...entry, has_file: false } : entry,
			),
		})),
	forget: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).filter((entry) => entry.id !== id),
		})),
	clearFinished: () =>
		set(({ entries }) => ({
			entries: latest(entries).filter(
				(entry) =>
					!isFinished(entry.status) ||
					entry.status === "failed" ||
					// Its Download is the only way left to the file.
					(entry.status === "succeeded" && !entry.saved && entry.has_file),
			),
		})),
}));

useExportTray.subscribe((state, previous) => {
	if (state.entries !== previous.entries) writeStored(state.entries);
});

if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key !== STORAGE_KEY && event.key !== null) return;
		const stored = storedIsStale ? undefined : readStored();
		if (stored !== undefined) useExportTray.setState({ entries: stored });
	});
