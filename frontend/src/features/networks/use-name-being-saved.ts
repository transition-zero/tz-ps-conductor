import { create } from "zustand";

type Save = { project: string; from: string; to: string };

// A rename of each network can run at the same time, so each one keeps its own name.
const useSaves = create<{ saves: Save[] }>(() => ({ saves: [] }));

export function beginSave(save: Save) {
	useSaves.setState((state) => ({ saves: [...state.saves, save] }));
}

export function endSave(save: Save) {
	useSaves.setState((state) => ({
		saves: state.saves.filter((one) => one !== save),
	}));
}

/** The name a rename sent from this tab is saving for `name`, until it returns. */
export function useNameBeingSaved(project: string, name: string) {
	return useSaves(
		({ saves }) =>
			saves.find((save) => save.project === project && save.from === name)?.to,
	);
}
