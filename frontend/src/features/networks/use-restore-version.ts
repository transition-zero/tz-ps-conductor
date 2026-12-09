import { create } from "zustand";

/** The control that opened the confirmation, which decides where the page goes after
 * the write. */
export type RestoreOrigin = "tab-bar" | "history-row" | "overview-row";

export interface RestoreTarget {
	project: string;
	name: string;
	version: string;
	origin: RestoreOrigin;
}

export interface RestoreWrite {
	project: string;
	name: string;
	restored: string;
	written: string;
	origin: RestoreOrigin;
}

// `wrote` is a new object each restore, so a watcher can tell one restore from the last.
export const useRestoreVersion = create<{
	target: RestoreTarget | null;
	wrote: RestoreWrite | null;
	open: (target: RestoreTarget) => void;
	// Closes only the target given, so a restore that settles late leaves a later
	// confirmation open.
	close: (target: RestoreTarget) => void;
	settle: (wrote: RestoreWrite) => void;
}>((set) => ({
	target: null,
	wrote: null,
	open: (target) => set({ target }),
	close: (target) =>
		set((state) => (state.target === target ? { target: null } : {})),
	settle: (wrote) => set({ wrote }),
}));
