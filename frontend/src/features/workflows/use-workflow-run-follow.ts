import { getRouteApi } from "@tanstack/react-router";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import { useEffect, useRef } from "react";
import { isUse, pathOfKey } from "@/features/workflows/run-keys";
import { useWorkflowReveal } from "@/features/workflows/use-workflow-reveal";
import type { WorkflowRunContextValue } from "@/features/workflows/use-workflow-run-context";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const GAVE_OUTPUT: ReadonlySet<NodeStatus> = new Set([
	"succeeded",
	"infeasible",
	"reused",
	"not_converged",
]);

/**
 * While the shown run is live, selects the use it runs, else the last that gave an
 * output, unfolding and opening the frames and calls around it and scrolling to it,
 * until the user selects another node or a function. The next run seen live is followed
 * again. A step the draft no longer holds is passed over.
 */
export function useWorkflowRunFollow({
	form,
	nodes,
	shown,
	isLive,
	drawsStatuses,
}: WorkflowRunContextValue): void {
	const reveal = useWorkflowReveal();
	const step = routeApi.useSearch({ select: (search) => search.step });
	const selectedFunction = routeApi.useSearch({
		select: (search) => search.function,
	});
	const following = useRef<{
		runId: string;
		set: string | undefined;
		isStopped: boolean;
	}>(undefined);
	useEffect(() => {
		const held = following.current;
		if (
			held !== undefined &&
			((step !== undefined && step !== held.set) ||
				selectedFunction !== undefined)
		)
			held.isStopped = true;
	}, [step, selectedFunction]);
	const pick = (wanted: (status: NodeStatus) => boolean) =>
		nodes?.nodes.filter((node) => wanted(node.status)).at(-1);
	const node =
		isLive && drawsStatuses
			? (pick((status) => status === "running") ??
				pick((status) => GAVE_OUTPUT.has(status)))
			: undefined;
	const running = node === undefined ? undefined : pathOfKey(node.step_key);
	const path =
		running !== undefined && form !== null && isUse(form, running)
			? running
			: undefined;
	const runId = isLive ? shown?.id : undefined;
	useEffect(() => {
		if (runId === undefined) return;
		if (following.current?.runId !== runId)
			following.current = { runId, set: undefined, isStopped: false };
		const held = following.current;
		if (path === undefined || held.isStopped || held.set === path) return;
		held.set = path;
		reveal(path);
	}, [runId, path, reveal]);
}
