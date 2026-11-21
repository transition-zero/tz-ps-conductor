import { useSyncExternalStore } from "react";
import { create } from "zustand";
import {
	componentPart,
	type DraftRecord,
	seriesPart,
} from "@/features/drafts/record";
import {
	draftKey,
	draftRevision,
	readDraftRecord,
	subscribeDrafts,
	undoEdit,
} from "@/features/drafts/store";

const STEPS = 20;

// `revision` is the draft's revision after the last recorded write. Any other write, by
// another tab or a Discard, moves it on and the history no longer counts: restoring a
// step would silently take that change back too.
type History = {
	project: string;
	network: string;
	// Each step's draft before its edit, both parts, and the edit's operation.
	past: readonly {
		record: DraftRecord | undefined;
		edit: number | undefined;
	}[];
	revision: number;
};

const pastAt = (history: History | undefined, revision: number) =>
	history?.revision === revision ? history.past : [];

export const useDraftUndo = create<{
	histories: Readonly<Record<string, History>>;
	// Records the draft as it was before `change` writes it. `change` returns the edit's
	// operation from `updateDraft` or `writeDraft`.
	undoable: (
		project: string,
		network: string,
		change: () => number | undefined,
	) => void;
	undo: (project: string, network: string) => void;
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
	const record = (project: string, network: string, past: History["past"]) =>
		set(({ histories }) => ({
			histories: {
				...histories,
				[draftKey(project, network)]: {
					project,
					network,
					// An emptied draft has nothing to go back to.
					past: readDraftRecord(project, network) === undefined ? [] : past,
					revision: draftRevision(project, network),
				},
			},
		}));
	return {
		histories: {},
		undoable: (project, network, change) => {
			const held = get().histories[draftKey(project, network)];
			const revision = draftRevision(project, network);
			const before = readDraftRecord(project, network);
			const edit = change();
			const after = readDraftRecord(project, network);
			const past = pastAt(held, revision);
			record(
				project,
				network,
				componentPart(after) === componentPart(before) &&
					seriesPart(after) === seriesPart(before)
					? past
					: [...past.slice(-(STEPS - 1)), { record: before, edit }],
			);
		},
		undo: (project, network) => {
			const past = pastAt(
				get().histories[draftKey(project, network)],
				draftRevision(project, network),
			);
			const step = past.at(-1);
			if (step === undefined) return;
			undoEdit(project, network, step.edit, step.record);
			record(project, network, past.slice(0, -1));
		},
	};
});

export function useCanUndo(project: string, network: string): boolean {
	const history = useDraftUndo(
		(state) => state.histories[draftKey(project, network)],
	);
	const revision = useSyncExternalStore(subscribeDrafts, () =>
		draftRevision(project, network),
	);
	return pastAt(history, revision).length > 0;
}
