import { type ReactNode, useMemo } from "react";
import type { WorkflowProblem } from "@/features/workflows/problems";
import type { WorkflowCheckState } from "@/features/workflows/use-workflow-check";
import { WorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

export function WorkflowProblemsProvider({
	problems,
	check,
	children,
}: {
	problems: WorkflowProblem[];
	// None for a workflow the server cannot read, which is never checked.
	check: WorkflowCheckState | undefined;
	children: ReactNode;
}) {
	const value = useMemo(
		() => (check === undefined ? null : { problems, check }),
		[problems, check],
	);
	return (
		<WorkflowProblemsContext value={value}>{children}</WorkflowProblemsContext>
	);
}
