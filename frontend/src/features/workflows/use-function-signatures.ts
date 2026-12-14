import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useMemo } from "react";
import { buildSignatures, type Signatures } from "@/features/workflows/scope";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

/** The signatures of the workflow's functions, by name, as the last check that passed gave them. */
export function useFunctionSignatures(): Signatures {
	const functions = useWorkflowProblemsContext()?.check.functions;
	return useMemo(
		() =>
			functions === undefined
				? new Map()
				: buildSignatures(
						JSON.parse(functions.form) as WorkflowForm,
						functions.signatures,
					),
		[functions],
	);
}
