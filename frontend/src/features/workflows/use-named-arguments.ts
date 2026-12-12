import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import { useState } from "react";

/**
 * The keywords a step held when first shown with no input. The form holds a variadic
 * first parameter's values there, and the catalog cannot tell that parameter from an
 * input, so a write to one of these names stays a keyword once it is cleared.
 */
export function useNamedArguments(node: WorkflowStepNode): ReadonlySet<string> {
	const [named] = useState(
		() =>
			new Set(node.input === undefined ? Object.keys(node.keywords ?? {}) : []),
	);
	return named;
}
