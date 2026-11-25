import { create } from "zustand";

export type NewNetworkTab = "blank" | "import" | "copy";

// `tab` outlives a close: the main button reopens the tab used last. `background`
// outlives the dialog that filled it, as the not-found page mounts its own.
export const useNewNetwork = create<{
	isOpen: boolean;
	tab: NewNetworkTab;
	project?: string;
	background: string[];
	open: (tab?: NewNetworkTab, project?: string) => void;
	setTab: (tab: NewNetworkTab) => void;
	close: () => void;
	toBackground: (id: string) => void;
	settle: (id: string) => void;
}>((set) => ({
	isOpen: false,
	tab: "blank",
	background: [],
	open: (tab, project) =>
		set((state) => ({ isOpen: true, tab: tab ?? state.tab, project })),
	setTab: (tab) => set({ tab }),
	close: () => set({ isOpen: false }),
	toBackground: (id) =>
		set((state) => ({ isOpen: false, background: [...state.background, id] })),
	settle: (id) =>
		set((state) => ({
			background: state.background.filter((held) => held !== id),
		})),
}));
