import { create } from "zustand";

type Target = { project: string; name: string };
type Save = { project: string; from: string; to: string };

export const useRenameNetwork = create<{
	target: Target | null;
	// A rename of each network can run at the same time, so each one keeps its own name.
	saves: Save[];
	open: (target: Target) => void;
	close: () => void;
	beginSave: (save: Save) => void;
	endSave: (save: Save) => void;
}>((set) => ({
	target: null,
	saves: [],
	open: (target) => set({ target }),
	close: () => set({ target: null }),
	beginSave: (save) => set((state) => ({ saves: [...state.saves, save] })),
	endSave: (save) =>
		set((state) => ({ saves: state.saves.filter((one) => one !== save) })),
}));

export function useNameBeingSaved(project: string, name: string) {
	return useRenameNetwork(
		({ saves }) =>
			saves.find((save) => save.project === project && save.from === name)?.to,
	);
}
