import { create } from "zustand";

type Target = { project: string; name: string };

export const useCustomStatisticPanel = create<{
	target: Target | null;
	open: (target: Target) => void;
	close: () => void;
}>((set) => ({
	target: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
}));
