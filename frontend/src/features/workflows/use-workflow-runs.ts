import {
	type QueryClient,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import {
	getGetWorkflowRunQueryKey,
	getListWorkflowRunNodesQueryKey,
	getListWorkflowRunStepsQueryKey,
	getListWorkflowRunsQueryKey,
	getListWorkflowRunsQueryOptions,
	getListWorkflowsQueryKey,
	getWorkflowRun,
	listWorkflowRunNodes,
	listWorkflowRunSteps,
	listWorkflowRuns,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useMemo } from "react";
import { RUN_POLL_MS } from "@/features/runs/constants";
import {
	WORKFLOW_RUN_POLL_MS,
	WORKFLOW_RUNS_LISTED,
} from "@/features/workflows/constants";
import { isRunLive } from "@/features/workflows/run-keys";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { isFollowedRename } from "@/features/workflows/workflow-renames";
import { isClientError } from "@/lib/errors";

// The most a page of a run's steps may hold.
const STEPS_PAGE = 200;

/**
 * The workflow's newest runs. A read that succeeds forgets the `Idempotency-Key` of each
 * start that went unanswered before it was sent, whoever sent it.
 */
export const workflowRunsQueryOptions = (project: string, name: string) => {
	const params = { workflow: name, limit: WORKFLOW_RUNS_LISTED };
	return {
		...getListWorkflowRunsQueryOptions(project, params),
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const kept = useWorkflowRunStarts.getState().keptFor(project, name);
			const page = await listWorkflowRuns(project, params, { signal });
			useWorkflowRunStarts.getState().forget(kept);
			return page;
		},
	};
};

/**
 * Reads the workflow's runs again once a start has answered, never joining a read sent
 * before it, which may predate the run. The run a start returned is listed at once, and
 * the project's workflows, which show each one's last run, are read again.
 */
export async function readRunsAfterStart(
	client: QueryClient,
	project: string,
	name: string,
	run?: WorkflowRun,
) {
	const { queryKey } = workflowRunsQueryOptions(project, name);
	await client.cancelQueries({ queryKey, exact: true });
	if (run !== undefined)
		client.setQueryData<WorkflowRunPage>(queryKey, (held) =>
			held === undefined
				? { items: [run], total: 1, limit: WORKFLOW_RUNS_LISTED, offset: 0 }
				: held.items.some((each) => each.id === run.id)
					? held
					: { ...held, items: [run, ...held.items], total: held.total + 1 },
		);
	void client.invalidateQueries({
		queryKey: getListWorkflowsQueryKey(project),
	});
	await client.invalidateQueries({
		queryKey: getListWorkflowRunsQueryKey(project),
	});
}

/**
 * Every step a run started, read page by page: the newest pass of a loop is listed last.
 * The list only grows, and a step that has finished never changes, so a read again
 * keeps the steps up to the first one still running and reads on from it.
 */
const runStepsQueryOptions = (id: string) => {
	const queryKey = getListWorkflowRunStepsQueryKey(id);
	return queryOptions({
		queryKey,
		queryFn: async ({ client, signal }) => {
			const was = client.getQueryData<WorkflowRunStep[]>(queryKey) ?? [];
			const running = was.findIndex((step) => step.status === "running");
			const items = was.slice(0, running === -1 ? was.length : running);
			let total = Number.POSITIVE_INFINITY;
			while (items.length < total) {
				const page = await listWorkflowRunSteps(
					id,
					{ limit: STEPS_PAGE, offset: items.length },
					{ signal },
				);
				total = page.total;
				if (page.items.length === 0) break;
				items.push(...page.items);
			}
			return items;
		},
	});
};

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
					queryKey: getGetWorkflowRunQueryKey(id),
				});
				// An invalidation joins a first read in flight, which may predate the end.
				const stepsKey = getListWorkflowRunStepsQueryKey(id);
				void client
					.cancelQueries({ queryKey: stepsKey, exact: true })
					.then(() => client.invalidateQueries({ queryKey: stepsKey }));
			}
			return nodes;
		},
		// A failed first read is tried again: Run to and Run from in a loop wait for it.
		refetchInterval: ({ state }) =>
			(state.data === undefined
				? isListedLive || state.error !== null
				: isRunLive(state.data)) && !isClientError(state.error)
				? WORKFLOW_RUN_POLL_MS
				: false,
	});
};

/**
 * One run of the workflow. The read that sees it end reads its steps again, which a run
 * whose nodes cannot be read polls in their place.
 */
export const workflowRunQueryOptions = (id: string) => {
	const queryKey = getGetWorkflowRunQueryKey(id);
	return queryOptions({
		queryKey,
		queryFn: async ({ client, signal }) => {
			const was = client.getQueryData<WorkflowRun>(queryKey);
			const run = await getWorkflowRun(id, { signal });
			if (isRunLive(was) && !isRunLive(run)) {
				const stepsKey = getListWorkflowRunStepsQueryKey(id);
				void client
					.cancelQueries({ queryKey: stepsKey, exact: true })
					.then(() => client.invalidateQueries({ queryKey: stepsKey }));
			}
			return run;
		},
	});
};

export interface WorkflowRuns {
	runs: WorkflowRun[] | undefined;
	// How many runs the workflow has, of which `runs` holds the newest.
	total: number | undefined;
	isListPending: boolean;
	isListError: boolean;
	refetchList: () => void;
	shown: WorkflowRun | undefined;
	live: WorkflowRun | undefined;
	nodes: WorkflowRunNodes | undefined;
	nodesError: Error | null;
	steps: ReadonlyMap<string, WorkflowRunStep>;
	isLive: boolean;
}

/**
 * The workflow's newest runs, and the run the canvas shows, `viewedRunId` or else the
 * newest, with its node statuses and steps. The shown run's status follows its nodes
 * once they are read, since they are polled more often than the list. `live` is the
 * workflow's live run, whichever run is shown.
 */
export function useWorkflowRuns(
	project: string,
	name: string,
	isStored: boolean,
	viewedRunId?: string,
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
	const isViewing = isStored && viewedRunId !== undefined;
	const viewedQuery = useQuery({
		...workflowRunQueryOptions(viewedRunId ?? ""),
		enabled: isViewing,
		refetchInterval: ({ state }) =>
			isRunLive(state.data) && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});
	const viewed =
		viewedQuery.data?.project === project &&
		(viewedQuery.data.name === name ||
			(viewedQuery.data.name !== null &&
				isFollowedRename({
					project,
					from: name,
					to: viewedQuery.data.name,
					isDraft: false,
				})))
			? viewedQuery.data
			: undefined;
	const base = isViewing ? viewed : runs?.[0];
	const isListedLive = isRunLive(base);
	const nodesQuery = useQuery({
		...runNodesQueryOptions(project, base?.id ?? "", isListedLive),
		enabled: base !== undefined,
	});
	const nodes = nodesQuery.data;
	const nodesError = base === undefined ? null : nodesQuery.error;
	const isLive = nodes === undefined ? isListedLive : isRunLive(nodes);
	const steps = useQuery({
		...runStepsQueryOptions(base?.id ?? ""),
		enabled: base !== undefined,
		refetchInterval: ({ state }) =>
			isLive && !isClientError(state.error) ? WORKFLOW_RUN_POLL_MS : false,
	}).data;
	const shown = useMemo(
		() =>
			base !== undefined && nodes !== undefined
				? { ...base, status: nodes.status }
				: base,
		[base, nodes],
	);
	const stepMap = useMemo(
		() => new Map((steps ?? []).map((step) => [step.step_key, step])),
		[steps],
	);
	const total = isStored ? list.data?.total : undefined;
	const isListPending = isStored && list.isPending;
	const isListError = isStored && list.isError;
	const { refetch } = list;
	return useMemo(
		() => ({
			runs,
			total,
			isListPending,
			isListError,
			refetchList: () => void refetch(),
			shown,
			live: isLive
				? shown
				: runs?.find((run) => run.id !== shown?.id && isRunLive(run)),
			nodes: base === undefined ? undefined : nodes,
			nodesError,
			steps: stepMap,
			isLive,
		}),
		[
			runs,
			total,
			isListPending,
			isListError,
			refetch,
			shown,
			isLive,
			base,
			nodes,
			nodesError,
			stepMap,
		],
	);
}
