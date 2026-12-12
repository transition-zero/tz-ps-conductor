import { queryOptions, useQuery } from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import {
	getListWorkflowRunNodesQueryKey,
	getListWorkflowRunStepsQueryKey,
	getListWorkflowRunStepsQueryOptions,
	getListWorkflowRunsQueryKey,
	getListWorkflowRunsQueryOptions,
	getListWorkflowsQueryKey,
	listWorkflowRunNodes,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useCallback, useMemo } from "react";
import { RUN_POLL_MS } from "@/features/runs/constants";
import {
	WORKFLOW_RUN_POLL_MS,
	WORKFLOW_RUNS_LISTED,
} from "@/features/workflows/constants";
import { isRunLive } from "@/features/workflows/run-keys";
import { isClientError } from "@/lib/errors";

// Only steps' started and finished times are read from it, so one page is enough.
const STEPS_READ = 200;

export const workflowRunsQueryOptions = (project: string, name: string) =>
	getListWorkflowRunsQueryOptions(project, {
		workflow: name,
		limit: WORKFLOW_RUNS_LISTED,
	});

/**
 * A run's node statuses, read again while the run is live. The read that sees the run
 * end reads the workflow's runs, the project's workflows and the run's steps again.
 */
const runNodesQueryOptions = (
	project: string,
	id: string,
	isListedLive: boolean,
) => {
	const queryKey = getListWorkflowRunNodesQueryKey(id);
	return queryOptions({
		queryKey,
		queryFn: async ({ client, signal }) => {
			const was = client.getQueryData<WorkflowRunNodes>(queryKey);
			const nodes = await listWorkflowRunNodes(id, { signal });
			if (
				(was === undefined ? isListedLive : isRunLive(was)) &&
				!isRunLive(nodes)
			) {
				void client.invalidateQueries({
					queryKey: getListWorkflowRunsQueryKey(project),
				});
				void client.invalidateQueries({
					queryKey: getListWorkflowsQueryKey(project),
				});
				void client.invalidateQueries({
					queryKey: getListWorkflowRunStepsQueryKey(id),
				});
			}
			return nodes;
		},
		refetchInterval: ({ state }) =>
			(state.data === undefined ? isListedLive : isRunLive(state.data)) &&
			!isClientError(state.error)
				? WORKFLOW_RUN_POLL_MS
				: false,
	});
};

export interface WorkflowRuns {
	runs: WorkflowRun[] | undefined;
	shown: WorkflowRun | undefined;
	live: WorkflowRun | undefined;
	nodes: WorkflowRunNodes | undefined;
	steps: ReadonlyMap<string, WorkflowRunStep>;
	isLive: boolean;
	refetch: () => Promise<void>;
}

/**
 * The workflow's newest runs, and the run the canvas shows, the newest, with its node
 * statuses and steps. The shown run's status follows its nodes once they are read,
 * since they are polled more often than the list.
 */
export function useWorkflowRuns(
	project: string,
	name: string,
	isStored: boolean,
): WorkflowRuns {
	const list = useQuery({
		...workflowRunsQueryOptions(project, name),
		enabled: isStored,
		refetchInterval: ({ state }) =>
			state.data?.items.some(isRunLive) === true && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});
	const runs = isStored ? list.data?.items : undefined;
	const newest = runs?.[0];
	const isListedLive = isRunLive(newest);
	const nodes = useQuery({
		...runNodesQueryOptions(project, newest?.id ?? "", isListedLive),
		enabled: newest !== undefined,
	}).data;
	const isLive = nodes === undefined ? isListedLive : isRunLive(nodes);
	const steps = useQuery({
		...getListWorkflowRunStepsQueryOptions(newest?.id ?? "", {
			limit: STEPS_READ,
		}),
		enabled: newest !== undefined,
		refetchInterval: ({ state }) =>
			isLive && !isClientError(state.error) ? WORKFLOW_RUN_POLL_MS : false,
	}).data;
	const shown = useMemo(
		() =>
			newest !== undefined && nodes !== undefined
				? { ...newest, status: nodes.status }
				: newest,
		[newest, nodes],
	);
	const stepMap = useMemo(
		() => new Map((steps?.items ?? []).map((step) => [step.step_key, step])),
		[steps],
	);
	const { refetch: refetchList } = list;
	const refetch = useCallback(async () => {
		await refetchList();
	}, [refetchList]);
	return useMemo(
		() => ({
			runs,
			shown,
			live: isLive ? shown : runs?.slice(1).find(isRunLive),
			nodes: newest === undefined ? undefined : nodes,
			steps: stepMap,
			isLive,
			refetch,
		}),
		[runs, shown, isLive, newest, nodes, stepMap, refetch],
	);
}
