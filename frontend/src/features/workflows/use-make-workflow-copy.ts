import { create } from "zustand";

export type CopySource = { project: string; name: string; versionId?: string };

export const useMakeWorkflowCopy = create<{
	source: CopySource | null;
	open: (source: CopySource) => void;
	close: () => void;
}>((set) => ({
	source: null,
	open: (source) => set({ source }),
	close: () => set({ source: null }),
}));
