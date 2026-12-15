import { useIsMutating } from "@tanstack/react-query";
import { restoreMutationKey } from "@/features/workflows/use-restore-workflow";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import { startRunMutationKey } from "@/features/workflows/use-start-workflow-run";
import { renameMutationKey } from "@/features/workflows/use-workflow-rename";

/** Whether a save, a restore, a start or a rename of the workflow is in flight. */
export function useWorkflowWriting(project: string, name: string) {
	const saving = useIsMutating({ mutationKey: saveMutationKey(project, name) });
	const restoring = useIsMutating({
		mutationKey: restoreMutationKey(project, name),
	});
	const starting = useIsMutating({
		mutationKey: startRunMutationKey(project, name),
	});
	const renaming = useIsMutating({
		mutationKey: renameMutationKey(project, name),
	});
	return saving + restoring + starting + renaming > 0;
}
