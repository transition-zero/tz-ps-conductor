import { useQuery } from "@tanstack/react-query";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useMemo } from "react";
import { RenameDialog } from "@/features/forms/rename-dialog";
import {
	type RenameTarget,
	useRenameWorkflow,
} from "@/features/workflows/use-rename-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowRename } from "@/features/workflows/use-workflow-rename";
import {
	storedWorkflowNames,
	unversionedDraftNames,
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
	const { project, name } = target;
	const rename = useWorkflowRename(target);
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const taken = useMemo(() => {
		const names = new Set([
			...storedWorkflowNames(workflows.data?.items ?? []),
			...unversionedDraftNames(drafts, project),
		]);
		names.delete(name);
		return names;
	}, [workflows.data, drafts, project, name]);
	return (
		<RenameDialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			kind="workflow"
			name={name}
			onRename={async (to) => workflowNameProblem(to, taken) ?? rename(to)}
		/>
	);
}
