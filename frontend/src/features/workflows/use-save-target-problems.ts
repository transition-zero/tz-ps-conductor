import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useMemo } from "react";
import {
	findSaveTargetProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";

export function useSaveTargetProblems(
	form: WorkflowForm | null,
): WorkflowProblem[] {
	const { t } = useLingui();
	const none = t`Choose the network this step saves to.`;
	const both = t`Save to a new version or a new network, not both.`;
	return useMemo(
		() =>
			form === null
				? []
				: findSaveTargetProblems(form).map(({ stepId, parameter, kind }) => ({
						message: kind === "none" ? none : both,
						stepId,
						parameter,
						source: "client" as const,
					})),
		[form, none, both],
	);
}
