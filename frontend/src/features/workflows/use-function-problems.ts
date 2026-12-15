import { useMemo } from "react";
import { functionOf } from "@/features/workflows/form";
import { listFunctionsWithin } from "@/features/workflows/functions";
import type { WorkflowProblem } from "@/features/workflows/problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

const NONE: WorkflowProblem[] = [];

/** The problems placed on the function `name` itself, not on a node inside it. */
export function useFunctionProblems(name: string): WorkflowProblem[] {
	const problems = useWorkflowProblemsContext()?.problems;
	return problems?.filter((problem) => problem.functionName === name) ?? NONE;
}

/**
 * The problems placed on the function `name`, on a node of it, or on a function a call
 * inside it names: what a shut call or the Functions strip marks.
 */
export function useFunctionRefusals(name: string): WorkflowProblem[] {
	const problems = useWorkflowProblemsContext()?.problems;
	const { form } = useWorkflowEditing();
	return useMemo(() => {
		if (problems === undefined || form === null) return NONE;
		const within = listFunctionsWithin(form, name);
		return problems.filter((problem) => {
			const owner =
				problem.functionName ??
				(problem.stepId === undefined
					? undefined
					: functionOf(form, problem.stepId));
			return owner !== undefined && within.includes(owner);
		});
	}, [problems, form, name]);
}
