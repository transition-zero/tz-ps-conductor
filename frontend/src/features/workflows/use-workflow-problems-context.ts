import { createContext, useContext } from "react";
import type { WorkflowProblem } from "@/features/workflows/problems";
import type { WorkflowCheckState } from "@/features/workflows/use-workflow-check";

export interface WorkflowProblemsState {
	problems: WorkflowProblem[];
	check: WorkflowCheckState;
}

export const WorkflowProblemsContext =
	createContext<WorkflowProblemsState | null>(null);

// Null where nothing is checked, as for a workflow the server cannot read.
export const useWorkflowProblemsContext = () =>
	useContext(WorkflowProblemsContext);
