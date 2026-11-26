import { useSyncExternalStore } from "react";
import type { FailureView } from "./failure-detail";

// The failure detail has one host, in ShellLayout, so a toast, a failed folder row or a
// failed export opens it through this store rather than mounting a dialog of its own.

let shown: FailureView | undefined;
const listeners = new Set<() => void>();

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

export function subscribeFailureDetail(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function showFailureDetail(view: FailureView): void {
	shown = view;
	notify();
}

export function closeFailureDetail(): void {
	shown = undefined;
	notify();
}

export function useShownFailure(): FailureView | undefined {
	return useSyncExternalStore(subscribeFailureDetail, () => shown);
}
