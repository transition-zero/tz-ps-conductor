import { create } from "zustand";

export type NewNetworkTab = "blank" | "import" | "copy";

/** A failed import the Import panel starts again: its name, and the file to ask for. */
export type ImportRetry = {
	replaces: string;
	name: string;
	fileName?: string;
	file?: File;
};

// `tab` outlives a close: the main button reopens the tab used last. `retry` does too,
// so the dialog does not redraw while it animates closed; the next `open` replaces it.
export const useNewNetwork = create<{
	isOpen: boolean;
	tab: NewNetworkTab;
	project?: string;
	retry?: ImportRetry;
	// Files dropped on the window, until the Import panel takes them.
	files?: File[];
	open: (tab?: NewNetworkTab, project?: string, retry?: ImportRetry) => void;
	dropFiles: (files: File[]) => void;
	takeFiles: () => void;
	setTab: (tab: NewNetworkTab) => void;
	close: () => void;
}>((set) => ({
	isOpen: false,
	tab: "blank",
	open: (tab, project, retry) =>
		set((state) => ({
			isOpen: true,
			tab: tab ?? state.tab,
			project,
			retry,
			files: undefined,
		})),
	// Keeps the project, which the open dialog may have changed.
	dropFiles: (files) => set({ tab: "import", files }),
	takeFiles: () => set({ files: undefined }),
	setTab: (tab) => set({ tab }),
	close: () => set({ isOpen: false }),
}));
