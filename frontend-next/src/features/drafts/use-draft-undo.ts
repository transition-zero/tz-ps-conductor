import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { Draft } from "@/features/drafts/draft";
import {
	draftKey,
	draftRevision,
	readDraft,
	restoreDraft,
	subscribeDrafts,
} from "@/features/drafts/store";

const STEPS = 20;

// `revision` is the draft's revision after the last recorded write. Any other write, by
// another tab or a Discard, moves it on and the history no longer counts: restoring a
// step would silently take that change back too. `step` is new with each write that
// changes the draft and each undo; the revision alone cannot name a write to a toast.
type History = {
	past: readonly (Draft | undefined)[];
	revision: number;
	step: number;
};

const pastAt = (history: History | undefined, revision: number) =>
	history?.revision === revision ? history.past : [];

let steps = 0;

export const useDraftUndo = create<{
	histories: Readonly<Record<string, History>>;
	// Records the component draft as it was before `change` writes it. Answers the
	// step it recorded, none when the draft did not change or Undo cannot take it back.
	undoable: (
		project: string,
		network: string,
		change: () => void,
	) => number | undefined;
	undo: (project: string, network: string) => void;
	// Undoes `step` only while it is still the last one.
	undoStep: (project: string, network: string, step: number) => void;
}>((set, get) => {
	const record = (
		project: string,
		network: string,
		past: History["past"],
		step: number,
	) => {
		// An emptied draft has nothing to go back to.
		const kept = readDraft(project, network) === undefined ? [] : past;
		set(({ histories }) => ({
			histories: {
				...histories,
				[draftKey(project, network)]: {
					past: kept,
					revision: draftRevision(project, network),
					step,
				},
			},
		}));
		return kept;
	};
	return {
		histories: {},
		undoable: (project, network, change) => {
			const held = get().histories[draftKey(project, network)];
			const revision = draftRevision(project, network);
			const before = readDraft(project, network);
			change();
			const after = readDraft(project, network);
			const past = pastAt(held, revision);
			if (after === before) {
				record(project, network, past, held?.step ?? 0);
				return undefined;
			}
			const step = ++steps;
			const kept = record(
				project,
				network,
				[...past.slice(-(STEPS - 1)), before],
				step,
			);
			return kept.length > 0 ? step : undefined;
		},
		undo: (project, network) => {
			const past = pastAt(
				get().histories[draftKey(project, network)],
				draftRevision(project, network),
			);
			if (past.length === 0) return;
			restoreDraft(project, network, past.at(-1));
			record(project, network, past.slice(0, -1), ++steps);
		},
		undoStep: (project, network, step) => {
			if (get().histories[draftKey(project, network)]?.step === step) {
				get().undo(project, network);
			}
		},
	};
});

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
		if (
			held?.step === step &&
			pastAt(held, draftRevision(project, network)).length > 0
		) {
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
	const revision = useSyncExternalStore(subscribeDrafts, () =>
		draftRevision(project, network),
	);
	return pastAt(history, revision).length > 0;
}
