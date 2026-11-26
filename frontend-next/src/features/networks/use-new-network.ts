import { create } from "zustand";

export type NewNetworkTab = "blank" | "import" | "copy";

// `tab` outlives a close: the main button reopens the tab used last.
export const useNewNetwork = create<{
	isOpen: boolean;
	tab: NewNetworkTab;
	project?: string;
	// A file the import panel starts from, as Choose format reopens it with.
	file?: File;
	open: (tab?: NewNetworkTab, project?: string, file?: File) => void;
	setTab: (tab: NewNetworkTab) => void;
	close: () => void;
}>((set) => ({
	isOpen: false,
	tab: "blank",
	open: (tab, project, file) =>
		set((state) => ({ isOpen: true, tab: tab ?? state.tab, project, file })),
	setTab: (tab) => set({ tab }),
	close: () => set({ isOpen: false, file: undefined }),
}));
