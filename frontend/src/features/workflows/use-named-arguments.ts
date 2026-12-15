import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import { create } from "zustand";
import {
	historyKey,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";

const NONE_HELD: ReadonlySet<string> = new Set();

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

// By `historyKey`, then by the base version and the node's id.
const useNamed = create<{
	held: Record<string, Record<string, ReadonlySet<string>>>;
}>(() => ({ held: {} }));

// A slot gone, discarded here or in another tab, takes its names with it, so a draft
// made again under its name reads its steps anew.
useWorkflowDrafts.subscribe(({ drafts }, previous) => {
	const { held } = useNamed.getState();
	const gone = Object.keys(held).filter((key) => {
		const [project, name, slot] = JSON.parse(key);
		return (
			workflowDraftOf(previous.drafts, project, name, slot) !== undefined &&
			workflowDraftOf(drafts, project, name, slot) === undefined
		);
	});
	if (gone.length > 0)
		useNamed.setState({
			held: Object.fromEntries(
				Object.entries(held).filter(([key]) => !gone.includes(key)),
			),
		});
});

/**
 * The keywords a step has held with no input, kept for the session across the canvas
 * and the dock. The form holds a variadic first parameter's values there, and the
 * catalog cannot tell that parameter from an input, so a write to one of these names
 * stays a keyword once it is cleared. A step given an input holds none, and so does a
 * call, whose arguments are all named.
 */
export function useNamedArguments(
	node: WorkflowStepNode | WorkflowCallNode,
): ReadonlySet<string> {
	const project = routeApi.useParams({ select: (params) => params.project });
	const workflow = routeApi.useParams({ select: (params) => params.workflow });
	const { slot, baseVersionId, isReadOnly } = useWorkflowEditing();
	const slotKey = historyKey(project, workflow, slot);
	const nodeKey = JSON.stringify([baseVersionId ?? null, node.id]);
	if (node.kind === "call") return NONE_HELD;
	const explicit = Object.keys(node.keywords ?? {});
	// An earlier version's node is not the edited one, so it holds nothing for it.
	if (isReadOnly)
		return node.input === undefined ? new Set(explicit) : NONE_HELD;
	const held = useNamed.getState().held[slotKey]?.[nodeKey] ?? new Set();
	if (node.input !== undefined) {
		if (held.size > 0)
			useNamed.setState((state) => ({
				held: {
					...state.held,
					[slotKey]: { ...state.held[slotKey], [nodeKey]: new Set() },
				},
			}));
		return NONE_HELD;
	}
	if (explicit.every((name) => held.has(name))) return held;
	const named = new Set([...held, ...explicit]);
	useNamed.setState((state) => ({
		held: {
			...state.held,
			[slotKey]: { ...state.held[slotKey], [nodeKey]: named },
		},
	}));
	return named;
}
