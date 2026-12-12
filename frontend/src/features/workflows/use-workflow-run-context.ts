import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { createContext, useContext } from "react";
import type { WorkflowRuns } from "@/features/workflows/use-workflow-runs";

export type WorkflowRunContextValue = WorkflowRuns & {
	form: WorkflowForm | null;
	// False over an earlier version, whose steps the run's statuses do not describe.
	drawsStatuses: boolean;
};

export const WorkflowRunContext = createContext<WorkflowRunContextValue>({
	runs: undefined,
	shown: undefined,
	live: undefined,
	nodes: undefined,
	steps: new Map(),
	isLive: false,
	refetch: async () => {},
	form: null,
	drawsStatuses: false,
});

export const useWorkflowRunContext = () => useContext(WorkflowRunContext);
