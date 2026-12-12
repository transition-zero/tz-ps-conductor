import { create } from "zustand";

export type RenameTarget = { project: string; name: string; isDraft: boolean };

export const useRenameWorkflow = create<{
	target: RenameTarget | null;
	open: (target: RenameTarget) => void;
	close: () => void;
}>((set) => ({
	target: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
}));
