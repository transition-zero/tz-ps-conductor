import { create } from "zustand";

const STORAGE_KEY = "conductor.workflow-folds";

type Folds = Record<string, string[]>;

function readStored(): Folds {
	try {
		const text = localStorage.getItem(STORAGE_KEY);
		const held: unknown = text === null ? {} : JSON.parse(text);
		return typeof held === "object" && held !== null ? (held as Folds) : {};
	} catch {
		return {};
	}
}

function writeStored(folds: Folds) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(folds));
	} catch {
		// A browser that will not store keeps the folds for this page only.
	}
}

interface FoldState {
	// The folded frames of each workflow, by its draft key; never part of the form.
	folds: Folds;
	setFolded: (key: string, ids: readonly string[], isFolded: boolean) => void;
}

export const useFolds = create<FoldState>()((set) => ({
	folds: readStored(),
	setFolded: (key, ids, isFolded) =>
		set((state) => {
			const held = new Set(state.folds[key] ?? []);
			for (const id of ids) {
				if (isFolded) held.add(id);
				else held.delete(id);
			}
			const folds = { ...state.folds, [key]: [...held] };
			writeStored(folds);
			return { folds };
		}),
}));

/** Whether a frame of the workflow is folded to one line. */
export function useIsFolded(key: string, id: string): boolean {
	return useFolds((state) => state.folds[key]?.includes(id) ?? false);
}
