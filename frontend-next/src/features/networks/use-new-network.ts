import { create } from "zustand";

type Dialog = "blank" | "import" | "copy";

export const useNewNetwork = create<{
	dialog: Dialog | null;
	project?: string;
	// A file the import dialog starts from, as Choose format reopens it with.
	file?: File;
	open: (dialog: Dialog, project?: string, file?: File) => void;
	close: () => void;
}>((set) => ({
	dialog: null,
	open: (dialog, project, file) => set({ dialog, project, file }),
	close: () => set({ dialog: null, project: undefined, file: undefined }),
}));
