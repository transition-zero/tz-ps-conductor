export const WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Typing toward a workflow's name: capitals go lower case and spaces become hyphens, so
 * "Raise gas" reads as `raise-gas` rather than being refused.
 */
export function toWorkflowName(typed: string): string {
	return typed.toLowerCase().replace(/[\s_]+/g, "-");
}
