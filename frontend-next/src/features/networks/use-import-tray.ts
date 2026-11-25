import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { create } from "zustand";
import {
	countsOf,
	type ImportedCounts,
	isFinished,
} from "@/features/networks/utils";

const STORAGE_KEY = "conductor.imports";
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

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
	| "error"
	| "failure_reason"
> & {
	counts: ImportedCounts | null;
	seenAt: string;
	failedPolls: number;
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
	error: imported.error ?? null,
	failure_reason: imported.failure_reason ?? null,
	counts: countsOf(imported),
	seenAt: new Date().toISOString(),
	failedPolls: 0,
});

/** Reads the stored list, dropping what is unreadable and any finished entry older than a week. */
export function readStoredImports(now = Date.now()): TrayEntry[] {
	return readStored(now) ?? [];
}

// Undefined where storage holds no list or cannot be read, so memory stands in.
function readStored(now = Date.now()): TrayEntry[] | undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw === null) return undefined;
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(entry): entry is TrayEntry =>
				typeof entry?.id === "string" &&
				typeof entry.status === "string" &&
				!(
					isFinished(entry.status) &&
					now - Date.parse(entry.finished_at ?? entry.submitted_at) >
						KEEP_FINISHED_MS
				),
		);
	} catch {
		return [];
	}
}

function writeStoredImports(entries: TrayEntry[]) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
	} catch {
		// Blocked or full storage keeps the list in this tab's memory only.
	}
}

// The file stays in memory only, so Import as works until a reload.
type Upload = { file: File; format: string };
const uploads = new Map<string, Upload>();
export const rememberUpload = (id: string, upload: Upload) =>
	uploads.set(id, upload);
export const uploadOf = (id: string) => uploads.get(id);
/** Takes an import's file for one retry, so a second click finds none. */
export function takeUpload(id: string) {
	const upload = uploads.get(id);
	uploads.delete(id);
	return upload;
}

type ImportTray = {
	entries: TrayEntry[];
	open: boolean;
	// The import the dialog is showing; the dialog, not the tray, reports how it ends.
	watching?: string;
	setOpen: (open: boolean) => void;
	watch: (id: string | undefined) => void;
	track: (imported: NetworkImport) => void;
	update: (imported: NetworkImport) => void;
	pollFailed: (id: string) => void;
	forget: (id: string) => void;
	clearFinished: () => void;
};

// Each change starts from the stored list, so a tab does not write back one it has
// not yet heard another tab change.
const latest = (entries: TrayEntry[]) => readStored() ?? entries;

export const useImportTray = create<ImportTray>((set) => ({
	entries: readStoredImports(),
	open: false,
	setOpen: (open) => set({ open }),
	watch: (watching) => set({ watching }),
	track: (imported) =>
		set(({ entries }) => ({
			entries: [
				entryOf(imported),
				...latest(entries).filter((entry) => entry.id !== imported.id),
			],
		})),
	update: (imported) =>
		set(({ entries }) => ({
			entries: latest(entries).map((entry) =>
				entry.id === imported.id ? entryOf(imported) : entry,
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
	forget: (id) => {
		uploads.delete(id);
		set(({ entries }) => ({
			entries: latest(entries).filter((entry) => entry.id !== id),
		}));
	},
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
	if (state.open && state.entries.length === 0)
		useImportTray.setState({ open: false });
});

if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key === STORAGE_KEY || event.key === null)
			useImportTray.setState({ entries: readStoredImports() });
	});
