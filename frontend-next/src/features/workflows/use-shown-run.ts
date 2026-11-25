import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import { useEffect, useMemo, useRef } from "react";
import { fromWireForm } from "@/features/workflows/functions";
import {
	runGraphQueryOptions,
	runNodesQueryOptions,
	runStepsQueryOptions,
	workflowRunsQueryOptions,
} from "@/features/workflows/runs";
import { findStaleSteps } from "@/features/workflows/stale";
import { isRunLive } from "@/features/workflows/statuses";
import { useEditorStore } from "@/features/workflows/use-editor-store";

export interface ShownRun {
	runs: WorkflowRun[] | undefined;
	run: WorkflowRun | undefined;
	nodes: WorkflowRunNodes | undefined;
	steps: Map<string, WorkflowRunStep>;
	graph: WorkflowRunGraph | undefined;
	isLive: boolean;
	// The run of the workflow that is live, shown or not.
	liveRun: WorkflowRun | undefined;
	// Each step whose output in the shown run the draft has made out of date.
	stale: Map<string, string>;
}

/** The run the canvas shows, its node statuses polled while it is live. */
export function useShownRun(
	project: string,
	name: string,
	form: WorkflowForm | undefined,
): ShownRun {
	const queryClient = useQueryClient();
	const shownRunId = useEditorStore((state) => state.shownRunId);
	const runs = useQuery(workflowRunsQueryOptions(project, name)).data?.items;
	const run =
		shownRunId === undefined
			? runs?.[0]
			: runs?.find((held) => held.id === shownRunId);
	const listedLive = isRunLive(run);
	const nodes = useQuery(runNodesQueryOptions(run?.id, listedLive)).data;
	const isLive = nodes === undefined ? listedLive : isRunLive(nodes);
	const steps = useQuery(runStepsQueryOptions(run?.id, isLive)).data;
	const graph = useQuery(runGraphQueryOptions(run?.id)).data;

	// The list learns that the run ended a poll later than its nodes do.
	const wasLive = useRef(false);
	useEffect(() => {
		if (wasLive.current && !isLive)
			void queryClient.invalidateQueries({
				queryKey: workflowRunsQueryOptions(project, name).queryKey,
			});
		wasLive.current = isLive;
	}, [isLive, queryClient, project, name]);

	const stepMap = useMemo(
		() => new Map((steps?.items ?? []).map((step) => [step.step_key, step])),
		[steps],
	);
	const stale = useMemo(
		() =>
			form === undefined || graph === undefined
				? new Map<string, string>()
				: findStaleSteps(form, fromWireForm(graph.workflow)),
		[form, graph],
	);
	return {
		runs,
		run: run && nodes ? { ...run, status: nodes.status } : run,
		nodes,
		steps: stepMap,
		graph,
		isLive,
		liveRun: runs?.find(isRunLive),
		stale,
	};
}
