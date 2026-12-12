import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useMemo } from "react";
import {
	joinProblems,
	placeProblem,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { useSaveTargetProblems } from "@/features/workflows/use-save-target-problems";
import type { WorkflowCheckState } from "@/features/workflows/use-workflow-check";

/** Every problem the editor shows for the form as it stands, placed where it can be. */
export function useWorkflowProblems(
	form: WorkflowForm | null,
	check: WorkflowCheckState,
	saveProblems: readonly WorkflowProblem[],
): WorkflowProblem[] {
	const client = useSaveTargetProblems(form);
	const { refusal } = check;
	return useMemo(
		() =>
			joinProblems(
				form == null || refusal == null
					? undefined
					: placeProblem(refusal, form, "check"),
				saveProblems,
				client,
			),
		[form, refusal, saveProblems, client],
	);
}
