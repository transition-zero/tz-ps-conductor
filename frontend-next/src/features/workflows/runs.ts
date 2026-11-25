import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import {
	getGetWorkflowRunGraphQueryOptions,
	getListWorkflowRunNodesQueryOptions,
	getListWorkflowRunStepsQueryOptions,
	getListWorkflowRunsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { POLL_MS } from "@/features/workflows/constants";
import { fromWireForm } from "@/features/workflows/functions";
import { isRunLive } from "@/features/workflows/statuses";

const hasLiveRun = (page: WorkflowRunPage | undefined) =>
	page?.items.some(isRunLive) ?? false;

function readStored(stored: StoredWorkflow): StoredWorkflow {
	return { ...stored, workflow: fromWireForm(stored.workflow) };
}

/** The stored workflow; one never saved is a draft alone, and is not asked for. */
export function storedWorkflowQueryOptions(
	project: string,
	name: string,
	isNew = false,
) {
	return getGetWorkflowQueryOptions(project, name, undefined, {
		query: { retry: false, enabled: !isNew, select: readStored },
	});
}

/** One saved version of a workflow, as a run of it ran it. */
export function workflowVersionQueryOptions(
	project: string,
	name: string,
	versionId: string | undefined,
) {
	return getGetWorkflowQueryOptions(
		project,
		name,
		{ version: versionId },
		{
			query: {
				enabled: versionId !== undefined,
				staleTime: Infinity,
				select: readStored,
			},
		},
	);
}

/** The runs of one workflow, newest first, read again while one of them is live. */
export function workflowRunsQueryOptions(project: string, name: string) {
	return getListWorkflowRunsQueryOptions(
		project,
		{ workflow: name, limit: 20 },
		{
			query: {
				refetchInterval: (query) =>
					hasLiveRun(query.state.data) ? POLL_MS * 2 : false,
			},
		},
	);
}

/** Every run of a project, for the list's last-run column. */
export function projectRunsQueryOptions(project: string) {
	return getListWorkflowRunsQueryOptions(project, { limit: 100 });
}

export function runNodesQueryOptions(
	runId: string | undefined,
	isLive: boolean,
) {
	return getListWorkflowRunNodesQueryOptions(runId ?? "", {
		query: {
			enabled: runId !== undefined,
			// The body carries the run's own status, so the poll stops when it says so.
			refetchInterval: (query) =>
				isLive || isRunLive(query.state.data) ? POLL_MS : false,
		},
	});
}

export function runStepsQueryOptions(
	runId: string | undefined,
	isLive: boolean,
) {
	return getListWorkflowRunStepsQueryOptions(
		runId ?? "",
		{ limit: 200 },
		{
			query: {
				enabled: runId !== undefined,
				refetchInterval: isLive ? POLL_MS : false,
			},
		},
	);
}

// A run's graph is the code it stored, which never changes.
export function runGraphQueryOptions(runId: string | undefined) {
	return getGetWorkflowRunGraphQueryOptions(runId ?? "", {
		query: {
			enabled: runId !== undefined,
			staleTime: Number.POSITIVE_INFINITY,
		},
	});
}
