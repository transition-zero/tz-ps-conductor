import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { changeCount } from "@/features/drafts/utils";

/**
 * Whether a draft stands before a solve, and `openSave`, which saves it first: Save and
 * solve, or Re-apply when the draft is stale.
 */
export function useSolveGate(project: string, name: string) {
	const drafted = changeCount(useDraftRecord(project, name)) > 0;
	const stale = useStaleDraft(project, name) !== undefined;
	const openSave = (solve: boolean) =>
		stale
			? useReapplyDraft.getState().open({ project, name })
			: useSaveVersion.getState().open({ project, name }, solve);
	return { drafted, stale, openSave };
}
