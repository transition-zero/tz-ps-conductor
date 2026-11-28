import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { create } from "zustand";
import { KEEP_FINISHED_MS } from "@/features/networks/constants";
import {
	countsOf,
	type ImportedCounts,
	isFinished,
} from "@/features/networks/utils";
import { frameworkToken } from "@/features/product-tips/framework-token";
import { track } from "@/features/product-tips/track";

const STORAGE_KEY = "conductor.imports";

export type TrayEntry = Pick<
	NetworkImport,
	| "id"
	| "project"
	| "name"
	| "file_name"
	| "status"
	| "phase"
	| "submitted_at"
	| "started_at"
	| "finished_at"
	| "failure_reason"
> & {
	counts: ImportedCounts | null;
	// The first problem only: a failed import can answer 100, and every row is stored.
	problem: LocatedMessage | null;
	seenAt: string;
	failedPolls: number;
	// Stored with the entry, so another tab's tracker does not send the import's end again.
	reported?: boolean;
};

const entryOf = (imported: NetworkImport): TrayEntry => ({
	id: imported.id,
	project: imported.project,
	name: imported.name,
	file_name: imported.file_name,
	status: imported.status,
	phase: imported.phase ?? null,
	submitted_at: imported.submitted_at,
	started_at: imported.started_at ?? null,
	finished_at: imported.finished_at ?? null,
	failure_reason: imported.failure_reason ?? null,
	counts: countsOf(imported),
	problem: imported.problems[0] ?? null,
	seenAt: new Date().toISOString(),
	failedPolls: 0,
});

/** Reads the stored list, dropping what is unreadable and any finished entry older than a day. */
export function readStoredImports(now = Date.now()): TrayEntry[] {
	return readStored(now) ?? [];
}

// Undefined where storage cannot be read, so memory stands in.
function readStored(now = Date.now()): TrayEntry[] | undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return (
			parsed
				.filter(
					(entry): entry is TrayEntry =>
						typeof entry?.id === "string" &&
						typeof entry.status === "string" &&
						(entry.counts === null || typeof entry.counts === "object") &&
						!(
							isFinished(entry.status) &&
							now - Date.parse(entry.finished_at ?? entry.submitted_at) >
								KEEP_FINISHED_MS
						),
				)
				// A row an earlier session stored holds no problem at all.
				.map((entry) => ({ ...entry, problem: entry.problem ?? null }))
		);
	} catch {
		return undefined;
	}
}

// Set while the last write failed, so the stored list is behind this tab's memory.
let storedIsStale = false;

function writeStoredImports(entries: TrayEntry[]) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
		storedIsStale = false;
	} catch {
		storedIsStale = true;
		// Blocked or full storage keeps the list in this tab's memory only.
	}
}

// The file stays in memory only, so Import as works until a reload.
type Upload = { file: File; format: string; framework: string };
const uploads = new Map<string, Upload>();
export const rememberUpload = (id: string, upload: Upload) =>
	uploads.set(id, upload);
export const uploadOf = (id: string) => uploads.get(id);

/** Sends how an import ended, once per tray entry. A taken name sends nothing, as the
 * dialog asks for another. */
export function reportImportEnd(imported: NetworkImport) {
	const { status, failure_reason: reason } = imported;
	if (status === "queued" || status === "running") return;
	if (reason === "network-exists") return;
	if (!useImportTray.getState().markReported(imported.id)) return;
	track("network_imported", {
		framework: frameworkToken(imported.framework),
		outcome: status,
		reason: reason ?? undefined,
	});
}

type ImportTray = {
	entries: TrayEntry[];
	open: boolean;
	// The import the dialog is showing; the dialog, not the tray, reports how it ends.
	watching?: string;
	// Failed imports whose Import as is uploading, so it cannot start twice.
	retrying: string[];
	setRetrying: (id: string, retrying: boolean) => void;
	setOpen: (open: boolean) => void;
	watch: (id: string | undefined) => void;
	track: (imported: NetworkImport) => void;
	update: (imported: NetworkImport) => void;
	pollFailed: (id: string) => void;
	// True when this call took an unreported entry; the one that does sends its end.
	markReported: (id: string) => boolean;
	forget: (id: string) => void;
	clearFinished: () => void;
};

// Each change starts from the stored list, so a tab does not write back one it has
// not yet heard another tab change.
const latest = (entries: TrayEntry[]) =>
	(storedIsStale ? undefined : readStored()) ?? entries;

export const useImportTray = create<ImportTray>((set, get) => ({
	entries: readStoredImports(),
	open: false,
	retrying: [],
	setRetrying: (id, retrying) =>
		set((state) => ({
			retrying: retrying
				? [...state.retrying, id]
				: state.retrying.filter((held) => held !== id),
		})),
	setOpen: (open) => set({ open }),
	watch: (watching) => set({ watching }),
	track: (imported) => {
		set(({ entries }) => ({
			entries: [
				entryOf(imported),
				...latest(entries).filter((entry) => entry.id !== imported.id),
			],
		}));
		// A tracker polls only an import still running, so one accepted finished is
		// reported here.
		if (isFinished(imported.status)) reportImportEnd(imported);
	},
	update: (imported) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id !== imported.id ||
				// A late poll does not take back an end another tab stored.
				(isFinished(entry.status) && !isFinished(imported.status))
					? entry
					: { ...entryOf(imported), reported: entry.reported },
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
	markReported: (id) => {
		const entries = latest(get().entries);
		if (!entries.some((entry) => entry.id === id && !entry.reported))
			return false;
		set({
			entries: entries.map((entry) =>
				entry.id === id ? { ...entry, reported: true } : entry,
			),
		});
		return true;
	},
	forget: (id) =>
		set(({ entries }) => ({
			entries: latest(entries).filter((entry) => entry.id !== id),
		})),
	clearFinished: () =>
		set(({ entries }) => ({
			entries: latest(entries).filter(
				(entry) => !isFinished(entry.status) || entry.status === "failed",
			),
		})),
}));

useImportTray.subscribe((state, previous) => {
	if (state.entries === previous.entries) return;
	writeStoredImports(state.entries);
	// A file is kept only while its import may still need a retry.
	for (const id of uploads.keys())
		if (
			!state.entries.some(
				(entry) =>
					entry.id === id &&
					(entry.status === "failed" || !isFinished(entry.status)),
			)
		)
			uploads.delete(id);
});

if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key !== STORAGE_KEY && event.key !== null) return;
		// While this tab could not store its list, another tab's holds none of its changes.
		const stored = storedIsStale ? undefined : readStored();
		if (stored !== undefined) useImportTray.setState({ entries: stored });
	});
