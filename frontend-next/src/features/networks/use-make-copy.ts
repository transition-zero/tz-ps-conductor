import { create } from "zustand";

type Source = { project: string; name: string; versionId?: string };

export const useMakeCopy = create<{
	source: Source | null;
	open: (source: Source) => void;
	close: () => void;
}>((set) => ({
	source: null,
	open: (source) => set({ source }),
	close: () => set({ source: null }),
}));
