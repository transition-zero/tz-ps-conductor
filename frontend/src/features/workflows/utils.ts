import {
	RESERVED_WORKFLOW_NAME,
	SUGGESTED_WORKFLOW_NAME,
	WORKFLOW_NAME,
} from "@/features/workflows/constants";
import type { WorkflowDraft } from "@/features/workflows/use-workflow-drafts";

export const buildDraftKey = (project: string, name: string) =>
	`${project}/${name}`;

export function listProjectDrafts(
	drafts: Record<string, WorkflowDraft>,
	project: string,
) {
	const prefix = `${project}/`;
	return Object.entries(drafts).flatMap(([key, draft]) =>
		key.startsWith(prefix) ? [{ name: key.slice(prefix.length), draft }] : [],
	);
}

export const isWorkflowName = (name: string) =>
	WORKFLOW_NAME.test(name) && name !== RESERVED_WORKFLOW_NAME;

export function suggestWorkflowName(taken: ReadonlySet<string>) {
	let suggestion = SUGGESTED_WORKFLOW_NAME;
	for (let count = 2; taken.has(suggestion); count += 1)
		suggestion = `${SUGGESTED_WORKFLOW_NAME}-${count}`;
	return suggestion;
}
