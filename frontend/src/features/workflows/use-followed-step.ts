import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { useEffect, useRef } from "react";
import { hasOutput } from "@/features/workflows/statuses";

export interface FollowedStep {
	id: string;
	key: string;
}

/**
 * While a run is live, the step it is running, else the last that gave an output: the
 * innermost such node, since a loop's entry comes before its body's.
 */
export function readFollowedStep(
	nodes: WorkflowRunNodes | undefined,
	isLive: boolean,
): FollowedStep | undefined {
	if (!isLive || nodes === undefined) return undefined;
	const pick = (wanted: (status: NodeStatus) => boolean) =>
		nodes.nodes.filter((node) => wanted(node.status)).at(-1);
	const node =
		pick((status) => status === "running") ??
		pick((status) => hasOutput(status));
	return node === undefined
		? undefined
		: { id: node.step_id, key: node.step_key };
}

/**
 * Scrolls the followed step into view as it moves, until the person scrolls the canvas
 * themselves during the run; a new run follows again.
 */
export function useFollowScroll(
	followed: FollowedStep | undefined,
	runId: string | undefined,
) {
	const userMoved = useRef(false);
	useEffect(() => {
		if (runId !== undefined) userMoved.current = false;
	}, [runId]);
	useEffect(() => {
		const onIntent = (event: Event) => {
			const target = event.target as Element | null;
			if (target?.closest?.("[data-workflow-canvas]")) userMoved.current = true;
		};
		window.addEventListener("wheel", onIntent, { passive: true });
		window.addEventListener("touchmove", onIntent, { passive: true });
		return () => {
			window.removeEventListener("wheel", onIntent);
			window.removeEventListener("touchmove", onIntent);
		};
	}, []);
	const id = followed?.id;
	useEffect(() => {
		if (id === undefined || userMoved.current) return;
		document
			.querySelector(`[data-node-id="${CSS.escape(id)}"]`)
			?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [id]);
}
