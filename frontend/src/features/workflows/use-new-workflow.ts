import { create } from "zustand";

export const useNewWorkflow = create<{
	project?: string;
	open: (project: string) => void;
	close: () => void;
}>((set) => ({
	project: undefined,
	open: (project) => set({ project }),
	close: () => set({ project: undefined }),
}));
