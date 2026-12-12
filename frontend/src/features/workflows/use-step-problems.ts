import {
	problemsOf,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

const NONE: WorkflowProblem[] = [];

export function useStepProblems(id: string): WorkflowProblem[] {
	const problems = useWorkflowProblemsContext()?.problems;
	return problems === undefined ? NONE : problemsOf(problems, id);
}
