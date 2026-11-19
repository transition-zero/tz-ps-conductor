interface NodeField {
	label: string;
	hint: string;
}

/** The editor names each field of a loop itself: the server describes a step's
 * parameters, but it describes no node kind. The key is the name the server uses, so a
 * refusal it puts on a field finds the line the graph draws. */
export const LOOP_FIELDS = {
	max_passes: {
		label: "Pass limit",
		hint: "The most passes the loop runs. It stops earlier when its finished-when test holds.",
	},
	on_limit: {
		label: "At the pass limit",
		hint: "What the loop does once it reaches the pass limit. Stop ends the run as not converged. Continue gives the last pass's output to the steps after the loop.",
	},
} as const satisfies Record<string, NodeField>;

/** The name the graph draws for a field the server names, which is the field's own name
 * where no node kind renames it. */
export function readFieldLabel(parameter: string): string {
	const held: Record<string, NodeField | undefined> = LOOP_FIELDS;
	return held[parameter]?.label ?? parameter;
}
