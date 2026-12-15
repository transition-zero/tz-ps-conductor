import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { UNDO_COALESCE_MS, UNDO_HISTORY } from "@/features/workflows/constants";
import type { WorkflowDraft } from "@/features/workflows/use-workflow-drafts";

export interface DraftHistory {
	past: WorkflowForm[];
	future: WorkflowForm[];
	// The last edit's coalescing key and time, so typing in one field is one undo step.
	last?: { coalesce: string; at: number };
}

export const EMPTY_HISTORY: DraftHistory = Object.freeze({
	past: [],
	future: [],
});

type Applied = [WorkflowDraft, DraftHistory] | undefined;

/**
 * The draft after `change`, and its history. An edit under the key of the one before,
 * within `UNDO_COALESCE_MS`, joins its undo step. Undefined when the form is unchanged.
 */
export function applyEdit(
	draft: WorkflowDraft,
	history: DraftHistory,
	change: (form: WorkflowForm) => WorkflowForm,
	coalesce: string | undefined,
	now: number,
): Applied {
	const form = change(draft.form);
	if (JSON.stringify(form) === JSON.stringify(draft.form)) return undefined;
	const last = coalesce === undefined ? undefined : { coalesce, at: now };
	if (
		coalesce !== undefined &&
		history.last?.coalesce === coalesce &&
		now - history.last.at < UNDO_COALESCE_MS
	) {
		// A burst back to its starting form is no change. `last` is dropped with its
		// step, so typing on starts a step of its own rather than joining an earlier one.
		if (JSON.stringify(form) === JSON.stringify(history.past.at(-1)))
			return [
				{ ...draft, form, edits: draft.edits - 1 },
				{ past: history.past.slice(0, -1), future: [] },
			];
		return [
			{ ...draft, form },
			{ ...history, future: [], last },
		];
	}
	return [
		{ ...draft, form, edits: draft.edits + 1 },
		{
			past: [...history.past, draft.form].slice(-UNDO_HISTORY),
			future: [],
			...(last !== undefined && { last }),
		},
	];
}

export function applyUndo(
	draft: WorkflowDraft,
	history: DraftHistory,
): Applied {
	const previous = history.past.at(-1);
	if (previous === undefined) return undefined;
	return [
		{ ...draft, form: previous, edits: draft.edits - 1 },
		{
			past: history.past.slice(0, -1),
			future: [draft.form, ...history.future],
		},
	];
}

export function applyRedo(
	draft: WorkflowDraft,
	history: DraftHistory,
): Applied {
	const [next, ...rest] = history.future;
	if (next === undefined) return undefined;
	return [
		{ ...draft, form: next, edits: draft.edits + 1 },
		{ past: [...history.past, draft.form], future: rest },
	];
}
