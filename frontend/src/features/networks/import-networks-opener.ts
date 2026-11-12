import { useSyncExternalStore } from "react";
import type { FileSource } from "#/lib/collect-files";

// The Import networks dialog has one host, in ShellLayout, so a caller anywhere opens
// it through this store rather than mounting its own.

export type ImportNetworksOpening = {
	// A new one for each opening, so the dialog starts again on a second folder.
	key: number;
} & (
	| { project: string; source: FileSource }
	// A folder import already started, by its id in `folder-imports`.
	| { run: number }
);

let opening: ImportNetworksOpening | undefined;
let openings = 0;
const listeners = new Set<() => void>();
let picker: ((project: string) => void) | undefined;

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

export function subscribeImportNetworks(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function openImportNetworks(project: string, source: FileSource): void {
	openings += 1;
	opening = { project, source, key: openings };
	notify();
}

export function showFolderImport(run: number): void {
	openings += 1;
	opening = { run, key: openings };
	notify();
}

export function closeImportNetworks(): void {
	opening = undefined;
	notify();
}

export function shownFolderImport(): number | undefined {
	return opening !== undefined && "run" in opening ? opening.run : undefined;
}

export function useImportNetworksOpening(): ImportNetworksOpening | undefined {
	return useSyncExternalStore(subscribeImportNetworks, () => opening);
}

// The host's folder input. A browser opens a picker only during the click that asks
// for it, so this must be called from that click's handler.
export function chooseFolderToImport(project: string): void {
	picker?.(project);
}

export function registerFolderPicker(
	open: (project: string) => void,
): () => void {
	picker = open;
	return () => {
		if (picker === open) {
			picker = undefined;
		}
	};
}
