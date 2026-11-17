import { getListWorkflowVariableTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";

/** The types a variable holds, with the label a modeller reads. The server owns the
 * vocabulary, so no page turns a name into a label of its own. */
export function variableTypesQueryOptions() {
	return getListWorkflowVariableTypesQueryOptions();
}
