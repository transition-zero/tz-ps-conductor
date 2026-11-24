import type { QueryClient } from "@tanstack/react-query";
import {
	getListWorkflowVariableTypesQueryOptions,
	getListWorkflowVariableTypesSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";

/** The types a variable holds, with the label a modeller reads. The server owns the
 * vocabulary, so no page turns a name into a label of its own. */
export function variableTypesQueryOptions() {
	return getListWorkflowVariableTypesSuspenseQueryOptions();
}

/** Read before the editor draws: a panel that drew first would show the name the form
 * carries, which is the Python class name. */
export async function loadVariableTypes(
	queryClient: QueryClient,
): Promise<void> {
	await queryClient.ensureQueryData(getListWorkflowVariableTypesQueryOptions());
}
