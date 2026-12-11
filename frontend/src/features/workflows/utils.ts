import { t } from "@lingui/core/macro";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { searchText } from "@/features/projects/utils";
import {
	DOCK_TABS,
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

export interface WorkflowRow {
	id: string;
	project: string;
	name: string;
	unsaved: boolean;
	run: WorkflowRun | null;
	updated: string | null;
}

export function workflowRows(
	project: string,
	stored: readonly Workflow[],
	drafts: Record<string, WorkflowDraft>,
): WorkflowRow[] {
	const saved = stored.flatMap(({ name, version, latest_run }) =>
		version === null
			? []
			: [
					{
						id: name,
						project,
						name,
						unsaved: false,
						run: latest_run,
						updated: version.created_at,
					},
				],
	);
	const unsaved = listProjectDrafts(drafts, project).map(({ name }) => ({
		id: `unsaved/${name}`,
		project,
		name,
		unsaved: true,
		run: null,
		updated: null,
	}));
	return [...unsaved, ...saved];
}

const byName = (a: WorkflowRow, b: WorkflowRow) => a.name.localeCompare(b.name);
const byUpdated = (a: WorkflowRow, b: WorkflowRow) =>
	Date.parse(a.updated ?? "") - Date.parse(b.updated ?? "");

export function sortWorkflowRows(
	rows: readonly WorkflowRow[],
	sort = "-updated",
): WorkflowRow[] {
	const compare = sort.endsWith("name") ? byName : byUpdated;
	const sign = sort.startsWith("-") ? -1 : 1;
	const sorted = (list: WorkflowRow[]) =>
		list.sort((a, b) => sign * compare(a, b));
	return [
		...rows.filter((row) => row.unsaved).sort(byName),
		...sorted(rows.filter((row) => !row.unsaved)),
	];
}

export function workflowNameProblem(
	name: string,
	taken: ReadonlySet<string>,
): string | undefined {
	if (name === RESERVED_WORKFLOW_NAME)
		return t`“${name}” is reserved. Choose another name.`;
	if (!isWorkflowName(name))
		return t`Use lower-case letters, digits and hyphens, starting with a letter.`;
	if (taken.has(name))
		return t`This project already has a workflow named ${name}.`;
	return undefined;
}

export type DockTab = (typeof DOCK_TABS)[number];

export type EditorSearch = {
	tab?: DockTab;
	step?: string;
	run?: string;
	version?: string;
};

export function validateEditorSearch(
	search: Record<string, unknown>,
): EditorSearch {
	const { tab, step, run, version } = search;
	return {
		tab: DOCK_TABS.find((value) => value === tab),
		step: searchText(step),
		run: searchText(run),
		version: searchText(version),
	};
}
