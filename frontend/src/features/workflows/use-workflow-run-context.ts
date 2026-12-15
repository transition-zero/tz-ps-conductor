import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { createContext, useContext } from "react";
import type { WorkflowRuns } from "@/features/workflows/use-workflow-runs";

export type WorkflowRunContextValue = WorkflowRuns & {
	form: WorkflowForm | null;
	// The form of the version the shown run ran, once read.
	ran: WorkflowForm | null;
	// False over an earlier version, whose steps the run's statuses do not describe.
	drawsStatuses: boolean;
	// Each out-of-date step's id, with the id of the first edit at or above it.
	stale: ReadonlyMap<string, string>;
};

export const WorkflowRunContext = createContext<WorkflowRunContextValue>({
	runs: undefined,
	total: undefined,
	isListPending: false,
	isListError: false,
	refetchList: () => {},
	shown: undefined,
	live: undefined,
	nodes: undefined,
	nodesError: null,
	steps: new Map(),
	isLive: false,
	form: null,
	ran: null,
	drawsStatuses: false,
	stale: new Map(),
});

export const useWorkflowRunContext = () => useContext(WorkflowRunContext);
