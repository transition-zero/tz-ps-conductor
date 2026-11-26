import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { changeCount } from "@/features/drafts/utils";
import type { Chosen } from "@/features/runs/solve-form";

/**
 * Whether a draft stands before a solve, and `openSave`, which saves it first: Save and
 * solve, or Re-apply when the draft is stale. Save and solve given `chosen` solves with
 * those options rather than asking for them.
 */
export function useSolveGate(project: string, name: string) {
	const count = changeCount(useDraftRecord(project, name));
	const drafted = count > 0;
	const stale = useStaleDraft(project, name) !== undefined;
	const openSave = (solve: boolean, chosen?: Chosen) =>
		stale
			? useReapplyDraft.getState().open({ project, name })
			: useSaveVersion.getState().open({ project, name }, solve, chosen);
	return { count, drafted, stale, openSave };
}
