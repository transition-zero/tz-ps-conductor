import { create } from "zustand";

export interface RestoreTarget {
	project: string;
	name: string;
	version: string;
}

export interface RestoreWrite {
	project: string;
	name: string;
	restored: string;
	written: string;
}

// `wrote` is a new object each restore, so a watcher can tell one restore from the last.
export const useRestoreVersion = create<{
	target: RestoreTarget | null;
	wrote: RestoreWrite | null;
	open: (target: RestoreTarget) => void;
	close: () => void;
	settle: (wrote: RestoreWrite) => void;
}>((set) => ({
	target: null,
	wrote: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
	settle: (wrote) => set({ wrote }),
}));
