import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { projectLabel } from "#/features/projects/reserved-project";
import { plural } from "#/lib/format-number";
import { type ProgressToast, progressToast } from "#/lib/progress-toast";
import {
	type FolderImportJob,
	type FolderImportStatus,
	hasEnded,
	importFiles,
} from "./folder-import";
import {
	showFolderImport,
	shownFolderImport,
	subscribeImportNetworks,
} from "./import-networks-opener";

// The folder imports of this page load, outside the dialog, so closing it or moving
// to another page keeps them. While the dialog does not show a run, one toast follows
// it, and its Show opens the dialog on it again.

export interface FolderImportRow {
	shown: string;
	name: string;
	file: File;
	status: FolderImportStatus;
}

export interface FolderImport {
	id: number;
	project: string;
	framework: string;
	rows: readonly FolderImportRow[];
}

export interface FolderImportCounts {
	total: number;
	ended: number;
	imported: number;
	failed: number;
	stopped: number;
	waiting: number;
	done: boolean;
}

const imports = new Map<number, FolderImport>();
const clients = new Map<number, QueryClient>();
const toasts = new Map<number, { toast: ProgressToast; words: string }>();
const listeners = new Set<() => void>();
let runs = 0;
let shown: number | undefined;
// Bumped by `forgetFolderImports`, so an upload loop of the runs forgotten stops.
let generation = 0;
let uploading = false;

export function countRows(
	rows: readonly FolderImportRow[],
): FolderImportCounts {
	const count = (state: FolderImportStatus["state"]) =>
		rows.filter((row) => row.status.state === state).length;
	const ended = rows.filter((row) => hasEnded(row.status)).length;
	return {
		total: rows.length,
		ended,
		imported: count("imported"),
		failed: count("failed"),
		stopped: count("stopped"),
		waiting: count("waiting"),
		done: ended === rows.length,
	};
}

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function syncToast(run: FolderImport) {
	const held = toasts.get(run.id);
	if (run.id === shown) {
		held?.toast.dismiss();
		toasts.delete(run.id);
		return;
	}
	const counts = countRows(run.rows);
	const into = projectLabel(run.project);
	const networks = plural(counts.total, "network");
	const words = !counts.done
		? `Importing ${networks} into ${into}. ${counts.ended} done.`
		: counts.imported === counts.total
			? `Imported ${networks} into ${into}.`
			: `Imported ${counts.imported} of ${networks} into ${into}.${counts.failed > 0 ? ` ${counts.failed} failed.` : ""}${counts.stopped > 0 ? ` ${counts.stopped} stopped.` : ""}`;
	if (held?.words === words) {
		return;
	}
	const toast = held?.toast ?? progressToast();
	toasts.set(run.id, { toast, words });
	const end = {
		action: { label: "Show", onClick: () => showFolderImport(run.id) },
		duration: Number.POSITIVE_INFINITY,
		dismissible: false,
	};
	if (!counts.done) {
		toast.pending(words, end);
	} else if (counts.failed > 0) {
		toast.fail(words, end);
	} else {
		toast.succeed(words, end);
	}
}

function forget(id: number) {
	toasts.get(id)?.toast.dismiss();
	toasts.delete(id);
	imports.delete(id);
	clients.delete(id);
}

// The dialog left a run: one it showed to the end is forgotten, any other carries on
// behind its toast.
subscribeImportNetworks(() => {
	const now = shownFolderImport();
	const left = shown === undefined ? undefined : imports.get(shown);
	shown = now;
	if (left !== undefined && left.id !== now && countRows(left.rows).done) {
		forget(left.id);
		notify();
	}
	for (const run of imports.values()) {
		syncToast(run);
	}
});

function update(
	id: number,
	change: (rows: readonly FolderImportRow[]) => FolderImportRow[],
) {
	const run = imports.get(id);
	if (run === undefined) {
		return;
	}
	const next = { ...run, rows: change(run.rows) };
	imports.set(id, next);
	syncToast(next);
	notify();
}

function report(id: number, shownPath: string) {
	return (status: FolderImportStatus) =>
		update(id, (rows) =>
			rows.map((row) => (row.shown === shownPath ? { ...row, status } : row)),
		);
}

function nextJob(): FolderImportJob | undefined {
	for (const run of imports.values()) {
		const row = run.rows.find((each) => each.status.state === "waiting");
		const queryClient = clients.get(run.id);
		if (row !== undefined && queryClient !== undefined) {
			return {
				file: row.file,
				name: row.name,
				project: run.project,
				framework: run.framework,
				queryClient,
				report: report(run.id, row.shown),
			};
		}
	}
	return undefined;
}

// Every run shares the one upload loop, so two runs never upload at once either.
function upload() {
	if (uploading) {
		return;
	}
	uploading = true;
	const started = generation;
	void importFiles(() =>
		started === generation ? nextJob() : undefined,
	).finally(() => {
		if (started !== generation) {
			return;
		}
		uploading = false;
		if (nextJob() !== undefined) {
			upload();
		}
	});
}

export function startFolderImport(
	queryClient: QueryClient,
	project: string,
	framework: string,
	files: readonly { shown: string; name: string; file: File }[],
): void {
	runs += 1;
	const id = runs;
	imports.set(id, {
		id,
		project,
		framework,
		rows: files.map((file) => ({ ...file, status: { state: "waiting" } })),
	});
	clients.set(id, queryClient);
	showFolderImport(id);
	upload();
}

export function stopFolderImport(id: number): void {
	update(id, (rows) =>
		rows.map((row) =>
			row.status.state === "waiting"
				? { ...row, status: { state: "stopped" } }
				: row,
		),
	);
}

// `name` replaces the row's name, for a retry under the next free name.
export function retryFolderImport(
	id: number,
	shownPath: string,
	name?: string,
): void {
	update(id, (rows) =>
		rows.map((row) =>
			row.shown === shownPath && row.status.state === "failed"
				? { ...row, name: name ?? row.name, status: { state: "waiting" } }
				: row,
		),
	);
	upload();
}

export function useFolderImport(id: number): FolderImport | undefined {
	return useSyncExternalStore(subscribe, () => imports.get(id));
}

export function forgetFolderImports(): void {
	for (const id of [...imports.keys()]) {
		forget(id);
	}
	shown = undefined;
	generation += 1;
	uploading = false;
	notify();
}
