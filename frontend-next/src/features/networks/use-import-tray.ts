import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { create } from "zustand";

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
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(STORAGE_KEY) ?? "[]",
		);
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
const uploads = new Map<string, { file: File; format: string }>();
export const rememberUpload = (id: string, file: File, format: string) =>
	uploads.set(id, { file, format });
export const uploadOf = (id: string) => uploads.get(id);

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

export const useImportTray = create<ImportTray>((set) => ({
	entries: readStoredImports(),
	open: false,
	setOpen: (open) => set({ open }),
	watch: (watching) => set({ watching }),
	track: (imported) =>
		set(({ entries }) => ({
			entries: [
				entryOf(imported),
				...entries.filter((entry) => entry.id !== imported.id),
			],
		})),
	update: (imported) =>
		set(({ entries }) => ({
			entries: entries.map((entry) =>
				entry.id === imported.id ? entryOf(imported) : entry,
			),
		})),
	pollFailed: (id) =>
		set(({ entries }) => ({
			entries: entries.map((entry) =>
				entry.id === id
					? { ...entry, failedPolls: entry.failedPolls + 1 }
					: entry,
			),
		})),
	forget: (id) =>
		set(({ entries }) => ({
			entries: entries.filter((entry) => entry.id !== id),
		})),
	clearFinished: () =>
		set(({ entries }) => ({
			entries: entries.filter(
				(entry) => !isFinished(entry.status) || entry.status === "failed",
			),
		})),
}));

useImportTray.subscribe((state, previous) => {
	if (state.entries !== previous.entries) writeStoredImports(state.entries);
});

if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key === STORAGE_KEY || event.key === null)
			useImportTray.setState({ entries: readStoredImports() });
	});
