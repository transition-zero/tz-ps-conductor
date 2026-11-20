import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { Draft } from "@/features/drafts/draft";
import {
	draftKey,
	readDraft,
	subscribeDrafts,
	writeDraft,
} from "@/features/drafts/store";

const STEPS = 20;

// `made` is the draft the last recorded write left. A draft changed any other way, by
// another tab or a Discard, is not it, and that history is dropped: restoring a step
// would silently take the other change back too.
type History = {
	past: readonly (Draft | undefined)[];
	made: Draft | undefined;
};

const NONE: History = { past: [], made: undefined };

export const useDraftUndo = create<{
	histories: Readonly<Record<string, History>>;
	// Records the component draft as it was before `change` writes it.
	undoable: (project: string, network: string, change: () => void) => void;
	undo: (project: string, network: string) => void;
}>((set, get) => ({
	histories: {},
	undoable: (project, network, change) => {
		const before = readDraft(project, network);
		change();
		const after = readDraft(project, network);
		if (after === before) return;
		const key = draftKey(project, network);
		const held = get().histories[key] ?? NONE;
		const past = held.made === before ? held.past : [];
		set(({ histories }) => ({
			histories: {
				...histories,
				[key]: { past: [...past.slice(-(STEPS - 1)), before], made: after },
			},
		}));
	},
	undo: (project, network) => {
		const key = draftKey(project, network);
		const held = get().histories[key] ?? NONE;
		if (!canUndo(held, readDraft(project, network))) return;
		writeDraft(project, network, held.past.at(-1));
		set(({ histories }) => ({
			histories: {
				...histories,
				[key]: {
					past: held.past.slice(0, -1),
					made: readDraft(project, network),
				},
			},
		}));
	},
}));

const canUndo = (history: History | undefined, current: Draft | undefined) =>
	history !== undefined && history.past.length > 0 && history.made === current;

export function useCanUndo(project: string, network: string): boolean {
	const history = useDraftUndo(
		(state) => state.histories[draftKey(project, network)],
	);
	const current = useSyncExternalStore(subscribeDrafts, () =>
		readDraft(project, network),
	);
	return canUndo(history, current);
}
