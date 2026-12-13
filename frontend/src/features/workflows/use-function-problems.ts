import type { WorkflowProblem } from "@/features/workflows/problems";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

const NONE: WorkflowProblem[] = [];

/** The problems placed on the function `name` itself, not on a node inside it. */
export function useFunctionProblems(name: string): WorkflowProblem[] {
	const problems = useWorkflowProblemsContext()?.problems;
	return problems?.filter((problem) => problem.functionName === name) ?? NONE;
}
