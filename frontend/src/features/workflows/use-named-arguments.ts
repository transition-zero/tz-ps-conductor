import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import { create } from "zustand";
import { historyKey } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const useNamed = create<{ held: Record<string, ReadonlySet<string>> }>(() => ({
	held: {},
}));

/**
 * The keywords a step held when it was first shown with no input, kept for the session
 * across the canvas and the dock. The form holds a variadic first parameter's values
 * there, and the catalog cannot tell that parameter from an input, so a write to one of
 * these names stays a keyword once it is cleared.
 */
export function useNamedArguments(node: WorkflowStepNode): ReadonlySet<string> {
	const project = routeApi.useParams({ select: (params) => params.project });
	const workflow = routeApi.useParams({ select: (params) => params.workflow });
	const { slot } = useWorkflowEditing();
	const key = `${historyKey(project, workflow, slot)}:${node.id}`;
	const held = useNamed.getState().held[key];
	if (held !== undefined) return held;
	const named = new Set(
		node.input === undefined ? Object.keys(node.keywords ?? {}) : [],
	);
	useNamed.setState((state) => ({ held: { ...state.held, [key]: named } }));
	return named;
}
