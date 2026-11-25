import { create } from "zustand";

export type NewNetworkTab = "blank" | "import" | "copy";

// `tab` outlives a close: the main button reopens the tab used last. `background`
// outlives the dialog that filled it, as the not-found page mounts its own.
export const useNewNetwork = create<{
	isOpen: boolean;
	tab: NewNetworkTab;
	project?: string;
	// A file dropped on the window, until the Import panel takes it.
	file?: File;
	background: string[];
	open: (tab?: NewNetworkTab, project?: string, file?: File) => void;
	dropFile: (file: File) => void;
	takeFile: () => void;
	setTab: (tab: NewNetworkTab) => void;
	close: () => void;
	toBackground: (id: string) => void;
	settle: (id: string) => void;
}>((set) => ({
	isOpen: false,
	tab: "blank",
	background: [],
	open: (tab, project, file) =>
		set((state) => ({ isOpen: true, tab: tab ?? state.tab, project, file })),
	// Keeps the project, which the open dialog may have changed.
	dropFile: (file) => set({ tab: "import", file }),
	takeFile: () => set({ file: undefined }),
	setTab: (tab) => set({ tab }),
	close: () => set({ isOpen: false }),
	toBackground: (id) =>
		set((state) => ({ isOpen: false, background: [...state.background, id] })),
	settle: (id) =>
		set((state) => ({
			background: state.background.filter((held) => held !== id),
		})),
}));
