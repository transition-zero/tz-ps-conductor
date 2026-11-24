import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { FlowPlace } from "#/lib/flow/flow-layout";
import { listIds } from "./workflow-edits";

export type WorkflowLayout = Readonly<Record<string, FlowPlace>>;

/** The code wins: a place whose node the form no longer holds is dropped, and a node with
 * no place is left to the automatic layout. Answers the layout it was given when it drops
 * nothing, so a change that moves nothing does not read as a move. */
export function reconcileLayout(
	form: WorkflowForm,
	layout: WorkflowLayout,
): WorkflowLayout {
	const held = listIds(form.steps);
	const kept = Object.entries(layout).filter(([name]) => isDrawn(held, name));
	if (kept.length === Object.keys(layout).length) {
		return layout;
	}
	return Object.fromEntries(kept);
}

/** The graph draws nodes of its own for a node of the form, such as a loop's input and its
 * finished-when test, named `<node id>:<part>`. No step id holds a colon, so the part before
 * the first one names the node that owns the place. */
function isDrawn(held: ReadonlySet<string>, name: string): boolean {
	return held.has(name.split(":")[0] ?? name);
}
