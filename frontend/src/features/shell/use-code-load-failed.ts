import { useSyncExternalStore } from "react";

// Listening from module load catches a route's first preload, which runs before any
// effect would.
let failed = false;
const listeners = new Set<() => void>();
window.addEventListener("vite:preloadError", () => {
	failed = true;
	for (const listener of listeners) listener();
});

/** Whether a code file has failed to load since the page opened, as Vite reports it. */
export function useCodeLoadFailed() {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => failed,
	);
}
