import { create } from "zustand";

type Dialog = "blank" | "import" | "copy";

export const useNewNetwork = create<{
	dialog: Dialog | null;
	project?: string;
	open: (dialog: Dialog, project?: string) => void;
	close: () => void;
}>((set) => ({
	dialog: null,
	open: (dialog, project) => set({ dialog, project }),
	close: () => set({ dialog: null, project: undefined }),
}));
