import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { RenameDialog } from "@/features/forms/rename-dialog";
import {
	type RenameTarget,
	useRenameWorkflow,
} from "@/features/workflows/use-rename-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowRename } from "@/features/workflows/use-workflow-rename";
import {
	draftNames,
	storedWorkflowNames,
	workflowNameProblem,
} from "@/features/workflows/utils";

export function WorkflowRenameDialog() {
	const target = useRenameWorkflow((state) => state.target);
	const close = useRenameWorkflow((state) => state.close);
	if (target === null) return null;
	return (
		<WorkflowRenameDialogFor
			key={JSON.stringify(target)}
			target={target}
			onClose={close}
		/>
	);
}

function WorkflowRenameDialogFor({
	target,
	onClose,
}: {
	target: RenameTarget;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const { project, name } = target;
	const queryClient = useQueryClient();
	const rename = useWorkflowRename(target);
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const takenAmong = (stored: readonly Workflow[]) => {
		const names = new Set([
			...storedWorkflowNames(stored),
			...draftNames(drafts, project),
		]);
		names.delete(name);
		return names;
	};
	// A draft's rename never reaches the server, which refuses a stored workflow's name for
	// a stored one, so the check needs the list: it waits for one a draft opened by its
	// address has not read yet.
	const readStoredNames = async () => {
		if (workflows.data !== undefined) return workflows.data.items;
		if (!target.isDraft) return [];
		return (
			await queryClient.ensureQueryData(getListWorkflowsQueryOptions(project))
		).items;
	};
	return (
		<RenameDialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			kind="workflow"
			name={name}
			onRename={async (to) => {
				let items: Awaited<ReturnType<typeof readStoredNames>>;
				try {
					items = await readStoredNames();
				} catch {
					return {
						aboveField: t`Could not check the workflow names. Try again.`,
					};
				}
				return workflowNameProblem(to, takenAmong(items)) ?? rename(to);
			}}
		/>
	);
}
