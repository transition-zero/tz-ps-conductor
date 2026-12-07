import { useSyncExternalStore } from "react";
import { create } from "zustand";
import {
	componentPart,
	constraintPart,
	type DraftRecord,
	seriesPart,
} from "@/features/drafts/record";
import {
	draftKey,
	draftRevision,
	draftsSettled,
	dropPendingEdit,
	readDraftRecord,
	subscribeDrafts,
	undoEdit,
} from "@/features/drafts/store";

const STEPS = 20;

// `revision` is the draft's revision after the last recorded write. Any other write, by
// another tab or a Discard, moves it on and the history no longer counts: restoring a
// step would silently take that change back too. `step` is new with each write that
// changes the draft and each undo; the revision alone cannot name a write to a toast.
type History = {
	project: string;
	network: string;
	// Each step's draft before its edit, both parts, and the edit's operation.
	past: readonly {
		record: DraftRecord | undefined;
		edit: number | undefined;
	}[];
	revision: number;
	step: number;
};

const pastAt = (history: History | undefined, revision: number) =>
	history?.revision === revision ? history.past : [];

let steps = 0;

export const useDraftUndo = create<{
	histories: Readonly<Record<string, History>>;
	// Records the draft as it was before `change` writes it. `change` returns the edit's
	// operation from `updateDraft` or `writeDraft`. Answers the step it recorded, none
	// when the draft did not change or Undo cannot take it back. An edit that empties the
	// draft clears the history unless `keepEmptied`.
	undoable: (
		project: string,
		network: string,
		change: () => number | undefined,
		keepEmptied?: boolean,
	) => number | undefined;
	// Takes `operation`, an edit whose write was refused, out of the draft's queue and out
	// of its Undo history. Steps made after it stay, their snapshots rewritten by
	// `without`, which is given them in order, the draft before the refused edit and the
	// draft as it stood with the refused edit still in it, and answers the snapshots
	// without that edit, or none where it cannot; with none the history is cleared
	// rather than left to restore a draft that holds the refused edit. The redraws that follow would drop every step,
	// so they are recorded again under the revision then current, unless the draft
	// changed another way meanwhile.
	dropStep: (
		project: string,
		network: string,
		operation: number | undefined,
		without?: (
			laters: readonly (DraftRecord | undefined)[],
			before: DraftRecord | undefined,
			now: DraftRecord | undefined,
		) => readonly (DraftRecord | undefined)[] | undefined,
	) => void;
	undo: (project: string, network: string) => void;
	// Undoes `step` only while it is still the last one.
	undoStep: (project: string, network: string, step: number) => void;
}>((set, get) => {
	subscribeDrafts(() => {
		const { histories } = get();
		const kept = Object.entries(histories).filter(
			([, { project, network, revision }]) =>
				draftRevision(project, network) === revision,
		);
		if (kept.length < Object.keys(histories).length) {
			set({ histories: Object.fromEntries(kept) });
		}
	});
	const record = (
		project: string,
		network: string,
		past: History["past"],
		step: number,
		keepEmptied = false,
	) => {
		const kept =
			!keepEmptied && readDraftRecord(project, network) === undefined
				? []
				: past;
		set(({ histories }) => ({
			histories: {
				...histories,
				[draftKey(project, network)]: {
					project,
					network,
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
		undoable: (project, network, change, keepEmptied = false) => {
			const held = get().histories[draftKey(project, network)];
			const revision = draftRevision(project, network);
			const before = readDraftRecord(project, network);
			const edit = change();
			const after = readDraftRecord(project, network);
			const past = pastAt(held, revision);
			if (
				componentPart(after) === componentPart(before) &&
				seriesPart(after) === seriesPart(before) &&
				constraintPart(after) === constraintPart(before)
			) {
				// Nothing changed, so an emptied draft's kept history stays.
				record(project, network, past, held?.step ?? 0, true);
				return undefined;
			}
			const step = ++steps;
			const kept = record(
				project,
				network,
				[...past.slice(-(STEPS - 1)), { record: before, edit }],
				step,
				keepEmptied,
			);
			return kept.length > 0 ? step : undefined;
		},
		dropStep: (project, network, operation, without) => {
			const held = get().histories[draftKey(project, network)];
			const at = held?.past.findIndex((each) => each.edit === operation) ?? -1;
			const now = readDraftRecord(project, network);
			if (!dropPendingEdit(project, network, operation) || held === undefined)
				return;
			const before = held.past[at]?.record;
			const after = held.past.slice(at + 1);
			const rewritten =
				after.length === 0
					? []
					: without?.(
							after.map((each) => each.record),
							before,
							now,
						);
			const past =
				at < 0 || rewritten === undefined
					? []
					: [
							...held.past.slice(0, at),
							...after.map((each, index) => ({
								...each,
								record: rewritten[index],
							})),
						];
			const parts = () => {
				const now = readDraftRecord(project, network);
				return [componentPart(now), seriesPart(now), constraintPart(now)];
			};
			const settled = parts();
			record(project, network, past, ++steps, true);
			void draftsSettled().then(() => {
				if (parts().every((part, index) => part === settled[index]))
					record(project, network, past, ++steps, true);
			});
		},
		undo: (project, network) => {
			const past = pastAt(
				get().histories[draftKey(project, network)],
				draftRevision(project, network),
			);
			const step = past.at(-1);
			if (step === undefined) return;
			undoEdit(project, network, step.edit, step.record);
			// Steps left before an emptied draft come from a `keepEmptied` edit.
			record(project, network, past.slice(0, -1), ++steps, true);
		},
		undoStep: (project, network, step) => {
			if (get().histories[draftKey(project, network)]?.step === step) {
				get().undo(project, network);
			}
		},
	};
});

/** Whether Undo still takes back `step`. */
export function stepIsCurrent(
	project: string,
	network: string,
	step: number,
): boolean {
	const held = useDraftUndo.getState().histories[draftKey(project, network)];
	return (
		held?.step === step &&
		pastAt(held, draftRevision(project, network)).length > 0
	);
}

// Calls `onStale` once Undo would no longer take back `step`: a later write or undo
// replaced it, or the draft was changed another way. Answers the unsubscribe.
export function watchStep(
	project: string,
	network: string,
	step: number,
	onStale: () => void,
): () => void {
	const check = () => {
		if (stepIsCurrent(project, network, step)) return;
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
