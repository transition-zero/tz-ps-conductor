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

function writeStored(folds: Folds): boolean {
	try {
		localStorage.setItem(FOLDS_STORAGE_KEY, JSON.stringify(folds));
		return true;
	} catch {
		// A browser that will not store them keeps the folds for this page only.
		return false;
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
	renameFolded: (
		project: string,
		name: string,
		from: string,
		to: string,
	) => void;
	// Forgets the folds of frames the workflow no longer holds.
	keepFolded: (project: string, name: string, ids: readonly string[]) => void;
}

const heldIn = (folds: Folds, key: string) =>
	(Object.hasOwn(folds, key) && folds[key]) || [];

/** Which frames of each workflow this viewer has folded, kept in the browser. */
export const useWorkflowFolds = create<WorkflowFolds>()((set) => {
	// The workflows whose folds the browser would not store, so the stored ones are stale.
	const unsaved = new Set<string>();
	const change = (
		project: string,
		name: string,
		next: (held: string[]) => string[],
	) =>
		set((state) => {
			const key = foldsKey(project, name);
			const held = heldIn(state.folds, key);
			const changed = next(held);
			if (
				changed.length === held.length &&
				changed.every((id, index) => id === held[index])
			)
				return state;
			// Another tab may have stored other workflows' folds since this one read them.
			const stored = Object.entries(readStored()).filter(
				([held]) => !unsaved.has(held),
			);
			const folds = {
				...state.folds,
				...Object.fromEntries(stored),
				[key]: changed,
			};
			if (writeStored(folds)) unsaved.clear();
			else unsaved.add(key);
			return { folds };
		});
	return {
		folds: readStored(),
		setFolded: (project, name, ids, isFolded) =>
			change(project, name, (held) => {
				const next = new Set(held);
				for (const id of ids)
					if (isFolded) next.add(id);
					else next.delete(id);
				return [...next];
			}),
		renameFolded: (project, name, from, to) =>
			change(project, name, (held) =>
				held.map((id) => (id === from ? to : id)),
			),
		keepFolded: (project, name, ids) =>
			change(project, name, (held) => held.filter((id) => ids.includes(id))),
	};
});

export const useIsFolded = (project: string, name: string, id: string) =>
	useWorkflowFolds((state) => isFoldedIn(state.folds, project, name, id));

export const isFoldedIn = (
	folds: Folds,
	project: string,
	name: string,
	id: string,
) => {
	return heldIn(folds, foldsKey(project, name)).includes(id);
};
