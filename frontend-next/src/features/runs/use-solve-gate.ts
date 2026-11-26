import { readDraftRecord } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { changeCount, invalidCells } from "@/features/drafts/utils";
import type { Chosen } from "@/features/runs/solve-form";

/**
 * Whether a draft stands before a solve, and `openSave`, which saves it first: Save and
 * solve, or Re-apply when the draft is stale. Save and solve given `chosen` solves with
 * those options rather than asking for them. A series cell that is not a number keeps
 * Save off (`unsavable`, and `savable` for the draft as it is when called), though not
 * Re-apply.
 */
export function useSolveGate(project: string, name: string) {
	const record = useDraftRecord(project, name);
	const count = changeCount(record);
	const drafted = count > 0;
	const stale = useStaleDraft(project, name) !== undefined;
	const unsavable = !stale && invalidCells(record) > 0;
	const savable = () =>
		stale || invalidCells(readDraftRecord(project, name)) === 0;
	const openSave = (solve: boolean, chosen?: Chosen) => {
		if (stale) useReapplyDraft.getState().open({ project, name });
		else if (savable())
			useSaveVersion.getState().open({ project, name }, solve, chosen);
	};
	return { count, drafted, stale, unsavable, savable, openSave };
}
