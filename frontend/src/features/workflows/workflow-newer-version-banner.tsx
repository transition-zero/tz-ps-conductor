import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { Button } from "@/ui/button";
import { TriangleAlertIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

/**
 * Shown while the edits to a stored workflow build on an older version than the stored
 * one: a save refused as stale re-reads it, and a draft opened from an earlier session
 * may already be behind. Hidden while a save of the workflow is in flight, whose answer
 * moves both.
 */
export function WorkflowNewerVersionBanner({
	project,
	workflow,
}: {
	project: string;
	workflow: string;
}) {
	const { t, i18n } = useLingui();
	const base = useWorkflowDrafts(
		(state) =>
			workflowDraftOf(state.drafts, project, workflow, "stored")?.baseVersionId,
	);
	const stored = useQuery({
		...getGetWorkflowQueryOptions(project, workflow),
		staleTime: "static",
	}).data;
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, workflow) }) > 0;
	if (
		base === undefined ||
		stored === undefined ||
		isSaving ||
		base === stored.version.version_id
	)
		return null;
	const reload = async () => {
		try {
			await useWorkflowDrafts.getState().discard(project, workflow, "stored");
		} catch {
			toast.add({
				title: t`Could not discard the workflow in this browser.`,
				type: "error",
			});
		}
	};
	const number = i18n.number(stored.version.version_number);
	return (
		<div
			role="alert"
			className="flex shrink-0 items-center gap-3 border-b border-warning/40 bg-warning/10 px-3.5 py-2 text-sm"
		>
			<TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
			<span className="font-medium">{t`This workflow changed since you opened it.`}</span>
			<span className="text-foreground-secondary">{t`Someone saved version ${number}.`}</span>
			<span className="grow" />
			<Button size="sm" variant="outline" onClick={() => void reload()}>
				{t`Reload`}
			</Button>
			<Button
				size="sm"
				onClick={() =>
					useWorkflowDrafts
						.getState()
						.rebase(project, workflow, stored.version.version_id)
				}
			>
				{t`Keep my changes`}
			</Button>
		</div>
	);
}
