import { create } from "zustand";
import type { AddCustomStatisticPlace } from "@/features/statistics/add-custom-statistic";

type Target = { project: string; name: string };

export const useCustomStatisticPanel = create<{
	target: Target | null;
	// Kept once the panel closes, as the focus goes back to it after.
	opener: AddCustomStatisticPlace | null;
	open: (target: Target, opener: AddCustomStatisticPlace) => void;
	close: () => void;
}>((set) => ({
	target: null,
	opener: null,
	open: (target, opener) => set({ target, opener }),
	close: () => set({ target: null }),
}));
