import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useRestoreWorkflow } from "@/features/workflows/use-restore-workflow";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { RotateCcwIcon } from "@/ui/icons";

export function WorkflowRestoreDialog({
	open,
	onOpenChange,
	version,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	version: StoredWorkflow;
}) {
	const { t, i18n } = useLingui();
	const { project, name } = version;
	const { restore, problem, isRestoring } = useRestoreWorkflow(project, name);
	const current = useQuery({
		...getGetWorkflowQueryOptions(project, name),
		staleTime: "static",
	}).data;
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, name) }) > 0;
	const edits = useWorkflowDrafts(
		(state) =>
			workflowDraftOf(state.drafts, project, name, "stored")?.edits ?? 0,
	);
	const from = i18n.number(version.version.version_number);
	const next =
		current === undefined
			? undefined
			: i18n.number(current.version.version_number + 1);
	return (
		<Dialog
			open={open}
			onOpenChange={(isOpen) => {
				if (!isRestoring) onOpenChange(isOpen);
			}}
		>
			<DialogContent showCloseButton={!isRestoring}>
				<DialogHeader>
					<DialogTitle>{t`Restore version ${from}?`}</DialogTitle>
					<DialogDescription>
						{next !== undefined &&
							t`It is saved as version ${next}. Every earlier version stays in the history.`}
					</DialogDescription>
					{edits > 0 && (
						<p className="text-sm text-warning-text">
							{t`${plural(edits, {
								one: "Your # unsaved change is discarded.",
								other: "Your # unsaved changes are discarded.",
							})}`}
						</p>
					)}
				</DialogHeader>
				{problem !== undefined && (
					<p
						role="alert"
						className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
					>
						{problem}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="ghost"
						size="lg"
						disabled={isRestoring}
						onClick={() => onOpenChange(false)}
					>
						{t`Cancel`}
					</Button>
					<Button
						size="lg"
						disabled={current === undefined || isSaving || isRestoring}
						onClick={() =>
							void restore(version.version.version_id).then((restored) => {
								if (restored !== undefined) onOpenChange(false);
							})
						}
					>
						<RotateCcwIcon />
						{t`Restore`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
