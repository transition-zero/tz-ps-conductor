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
// would silently take the other change back too. `step` is new with each write and
// each undo; `made` cannot tell them apart when two leave the draft empty.
type History = {
	past: readonly (Draft | undefined)[];
	made: Draft | undefined;
	step: number;
};

const NONE: History = { past: [], made: undefined, step: 0 };

let steps = 0;

export const useDraftUndo = create<{
	histories: Readonly<Record<string, History>>;
	// Records the component draft as it was before `change` writes it. Answers the
	// step it recorded, none when the draft did not change.
	undoable: (
		project: string,
		network: string,
		change: () => void,
	) => number | undefined;
	undo: (project: string, network: string) => void;
	// Undoes `step` only while it is still the last one.
	undoStep: (project: string, network: string, step: number) => void;
}>((set, get) => ({
	histories: {},
	undoable: (project, network, change) => {
		const before = readDraft(project, network);
		change();
		const after = readDraft(project, network);
		if (after === before) return undefined;
		const key = draftKey(project, network);
		const held = get().histories[key] ?? NONE;
		const past = held.made === before ? held.past : [];
		const step = ++steps;
		set(({ histories }) => ({
			histories: {
				...histories,
				[key]: {
					past: [...past.slice(-(STEPS - 1)), before],
					made: after,
					step,
				},
			},
		}));
		return step;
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
					step: ++steps,
				},
			},
		}));
	},
	undoStep: (project, network, step) => {
		if (get().histories[draftKey(project, network)]?.step === step) {
			get().undo(project, network);
		}
	},
}));

const canUndo = (history: History | undefined, current: Draft | undefined) =>
	history !== undefined && history.past.length > 0 && history.made === current;

// Calls `onStale` once Undo would no longer take back `step`: a later write or undo
// replaced it, or the draft was changed another way. Answers the unsubscribe.
export function watchStep(
	project: string,
	network: string,
	step: number,
	onStale: () => void,
): () => void {
	const check = () => {
		const held = useDraftUndo.getState().histories[draftKey(project, network)];
		if (held?.step === step && canUndo(held, readDraft(project, network))) {
			return;
		}
		stop();
		onStale();
	};
	const unsubscribeUndo = useDraftUndo.subscribe(check);
	const unsubscribeDrafts = subscribeDrafts(check);
	function stop() {
		unsubscribeUndo();
		unsubscribeDrafts();
	}
	return stop;
}

export function useCanUndo(project: string, network: string): boolean {
	const history = useDraftUndo(
		(state) => state.histories[draftKey(project, network)],
	);
	const current = useSyncExternalStore(subscribeDrafts, () =>
		readDraft(project, network),
	);
	return canUndo(history, current);
}
