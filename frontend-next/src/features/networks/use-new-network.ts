import { create } from "zustand";

export type NewNetworkTab = "blank" | "import" | "copy";

// `tab` outlives a close: the main button reopens the tab used last.
export const useNewNetwork = create<{
	isOpen: boolean;
	tab: NewNetworkTab;
	project?: string;
	open: (tab?: NewNetworkTab, project?: string) => void;
	setTab: (tab: NewNetworkTab) => void;
	close: () => void;
}>((set) => ({
	isOpen: false,
	tab: "blank",
	open: (tab, project) =>
		set((state) => ({ isOpen: true, tab: tab ?? state.tab, project })),
	setTab: (tab) => set({ tab }),
	close: () => set({ isOpen: false, project: undefined }),
}));
