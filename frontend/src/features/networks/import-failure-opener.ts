import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { useSyncExternalStore } from "react";

// The import failure detail has one host, in ShellLayout, so a toast or a failed folder
// row opens it through this store rather than mounting a dialog of its own.

let shown: NetworkImport | undefined;
const listeners = new Set<() => void>();

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

export function subscribeImportFailure(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function showImportFailure(imported: NetworkImport): void {
	shown = imported;
	notify();
}

export function closeImportFailure(): void {
	shown = undefined;
	notify();
}

export function useShownImportFailure(): NetworkImport | undefined {
	return useSyncExternalStore(subscribeImportFailure, () => shown);
}
