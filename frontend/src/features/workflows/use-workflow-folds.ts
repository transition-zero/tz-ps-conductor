import { create } from "zustand";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";

type Folds = Record<string, string[]>;

const foldsKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

function readStored(): Folds {
	try {
		const text = localStorage.getItem(FOLDS_STORAGE_KEY);
		const held: unknown = text === null ? {} : JSON.parse(text);
		return typeof held === "object" && held !== null && !Array.isArray(held)
			? (held as Folds)
			: {};
	} catch {
		return {};
	}
}

function writeStored(folds: Folds) {
	try {
		localStorage.setItem(FOLDS_STORAGE_KEY, JSON.stringify(folds));
	} catch {
		// A browser that will not store them keeps the folds for this page only.
	}
}

interface WorkflowFolds {
	// The folded frames of each workflow, by `[project, name]`; never part of a draft.
	folds: Folds;
	setFolded: (
		project: string,
		name: string,
		ids: readonly string[],
		isFolded: boolean,
	) => void;
}

/** Which frames of each workflow this viewer has folded, kept in the browser. */
export const useWorkflowFolds = create<WorkflowFolds>()((set) => ({
	folds: readStored(),
	setFolded: (project, name, ids, isFolded) =>
		set((state) => {
			const key = foldsKey(project, name);
			const held = new Set(
				Object.hasOwn(state.folds, key) ? state.folds[key] : [],
			);
			for (const id of ids)
				if (isFolded) held.add(id);
				else held.delete(id);
			const folds = { ...state.folds, [key]: [...held] };
			writeStored(folds);
			return { folds };
		}),
}));

export const useIsFolded = (project: string, name: string, id: string) =>
	useWorkflowFolds((state) => isFoldedIn(state.folds, project, name, id));

export const isFoldedIn = (
	folds: Folds,
	project: string,
	name: string,
	id: string,
) => {
	const key = foldsKey(project, name);
	return Object.hasOwn(folds, key) && (folds[key]?.includes(id) ?? false);
};
