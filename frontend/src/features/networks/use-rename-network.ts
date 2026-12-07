import { create } from "zustand";

type Target = { project: string; name: string };
type Save = { project: string; from: string; to: string };

export const useRenameNetwork = create<{
	target: Target | null;
	saving: Save | null;
	open: (target: Target) => void;
	close: () => void;
	beginSave: (saving: Save) => void;
	endSave: () => void;
}>((set) => ({
	target: null,
	saving: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
	beginSave: (saving) => set({ saving }),
	endSave: () => set({ saving: null }),
}));

/**
 * The name a rename now being saved will give the network at `project` and `name`, or
 * `undefined` while no rename of it is in flight.
 */
export function useNameBeingSaved(project: string, name: string) {
	return useRenameNetwork(({ saving }) =>
		saving?.project === project && saving.from === name ? saving.to : undefined,
	);
}
