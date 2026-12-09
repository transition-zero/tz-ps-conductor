import { useSyncExternalStore } from "react";

// Listening from module load catches a route's first preload, which runs before any
// effect would.
let failed = false;
const listeners = new Set<() => void>();
// Vite also reports a module that loaded and then threw; that is a bug, not a missing
// file, and belongs to the boundaries.
const MISSING =
	/dynamically imported module|Importing a module script failed|Unable to preload CSS/;
window.addEventListener("vite:preloadError", (event) => {
	if (!MISSING.test(String((event as Event & { payload?: unknown }).payload)))
		return;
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
