import { t } from "@lingui/core/macro";
import { type QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { getGetWorkflowRunQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryOptions,
	getWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import type { KeyboardEvent } from "react";
import type { ExpressionNetwork } from "@/features/expressions/expression-editor";
import { searchText } from "@/features/projects/utils";
import {
	COPY_SUFFIX,
	DOCK_TABS,
	PYTHON_CONSTANTS,
	PYTHON_KEYWORDS,
	RESERVED_WORKFLOW_NAME,
	type StepTone,
	SUGGESTED_WORKFLOW_NAME,
	WORKFLOW_NAME,
} from "@/features/workflows/constants";
import {
	type Drafts,
	projectDraftsOf,
} from "@/features/workflows/use-workflow-drafts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { readReference } from "@/features/workflows/values";

/**
 * The names a project's drafts hold in either slot. A name for a new or moved workflow
 * must avoid them all: the editor would show a `stored` slot found there as its edits.
 */
export const draftNames = (drafts: Drafts, project: string) =>
	Object.keys(projectDraftsOf(drafts, project));

/** The names of a project's drafts that no stored version underlies. */
export const unversionedDraftNames = (drafts: Drafts, project: string) =>
	Object.entries(projectDraftsOf(drafts, project)).flatMap(([name, slots]) =>
		slots.draft === undefined ? [] : [name],
	);

const isMovedRun = (run: WorkflowRun, project: string, name: string) =>
	run.project === project &&
	run.name === name &&
	run.workflow_version_id !== null;

/**
 * The keys of the single-run reads the cache holds for the runs a stored rename of `name`
 * takes: those of one of its versions, which the server reads under the name the workflow
 * has now. A run of no stored version keeps the name it ran under.
 */
export const movedRunKeys = (
	queryClient: QueryClient,
	project: string,
	name: string,
) =>
	queryClient
		.getQueryCache()
		.findAll({
			predicate: ({ queryKey, state }) => {
				const held = state.data as WorkflowRun | undefined;
				return (
					queryKey.length === 1 &&
					queryKey[0] === getGetWorkflowRunQueryKey(held?.id ?? "")[0] &&
					held !== undefined &&
					isMovedRun(held, project, name)
				);
			},
		})
		.map(({ queryKey }) => queryKey);

/**
 * Gives the cached runs a stored rename of `from` takes the name `to`, as the server now
 * answers them, and answers the single-run keys it changed, so a run view or the live run
 * on the bar does not take them for another workflow's until they are read again. They
 * join the runs a cached page of `to` holds. The new list's total leaves out only the runs
 * on the page that keep the old name, so until the read again lands it can be high, and
 * low only by runs of `to` this cache never read.
 */
export function renameCachedRuns(
	queryClient: QueryClient,
	project: string,
	from: string,
	to: string,
) {
	const page = queryClient.getQueryData<WorkflowRunPage>(
		workflowRunsQueryOptions(project, from).queryKey,
	);
	if (page !== undefined) {
		const items = page.items.flatMap((run) =>
			isMovedRun(run, project, from) ? [{ ...run, name: to }] : [],
		);
		const destination = workflowRunsQueryOptions(project, to).queryKey;
		const held = queryClient.getQueryData<WorkflowRunPage>(destination);
		const moved = new Set(items.map((run) => run.id));
		const joined = [
			...items,
			...(held?.items ?? []).filter((run) => !moved.has(run.id)),
		].sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at));
		queryClient.setQueryData<WorkflowRunPage>(destination, {
			...page,
			items: joined.slice(0, page.limit),
			total:
				page.total - (page.items.length - items.length) + (held?.total ?? 0),
		});
	}
	const keys = movedRunKeys(queryClient, project, from);
	for (const queryKey of keys)
		queryClient.setQueryData<WorkflowRun>(
			queryKey,
			(held) => held && { ...held, name: to },
		);
	return keys;
}

let clock = 0;
const begun = new WeakMap<object, number>();
const landed = new WeakMap<object, number>();

/**
 * Sends `request` and marks its answer with when it began, so the cache can tell a
 * stored workflow read or written before the one it holds landed.
 */
export async function inOrder<T extends object>(
	request: () => Promise<T>,
): Promise<T> {
	const start = ++clock;
	const answer = await request();
	begun.set(answer, start);
	return answer;
}

/**
 * The current version of a stored workflow. A write that began before the version the
 * cache holds landed may be older: it is kept out when the held version's number is
 * higher. Any later write is taken whatever its number or time, since a workflow
 * renamed or made again starts another history. Answers not sent through `inOrder`
 * are always taken.
 */
export const storedWorkflowQueryOptions = (project: string, name: string) =>
	getGetWorkflowQueryOptions(project, name, undefined, {
		query: {
			queryFn: ({ signal }) =>
				inOrder(() => getWorkflow(project, name, undefined, { signal })),
			// Runs on a `select`'s result too, so a read of this query selects nothing.
			structuralSharing: (held: unknown, next: unknown) => {
				const kept = held as StoredWorkflow | undefined;
				const written = next as StoredWorkflow;
				if (
					kept !== undefined &&
					(begun.get(written) ?? Number.POSITIVE_INFINITY) <
						(landed.get(kept) ?? 0) &&
					kept.version.version_number > written.version.version_number
				)
					return kept;
				const shared = replaceEqualDeep(kept, written);
				landed.set(shared, ++clock);
				return shared;
			},
		},
	});

/** Scrolls the node `id` into view; false when it is not drawn. */
export function scrollToNode(id: string): boolean {
	const node = document.querySelector(
		`[data-workflow-node="${CSS.escape(id)}"]`,
	);
	node?.scrollIntoView({ block: "nearest", inline: "nearest" });
	return node !== null;
}

// A pending or failed read counts as available; only the server's own no withholds them.
export const workflowsAvailable = (capabilities: Capabilities | undefined) =>
	capabilities?.workflow_runs.is_available !== false;

export const storedWorkflowNames = (workflows: readonly Workflow[]) =>
	workflows.flatMap(({ name, version }) => (version === null ? [] : [name]));

type NameFault = "start" | "characters" | "hyphen" | "keyword" | "reserved";

/** Why the backend would refuse `name` for a stored workflow, as `_names.py` rules. */
function workflowNameFault(name: string): NameFault | undefined {
	if (!/^[a-z]/.test(name)) return "start";
	if (!/^[a-z0-9-]*$/.test(name)) return "characters";
	if (!WORKFLOW_NAME.test(name)) return "hyphen";
	if (PYTHON_KEYWORDS.has(name)) return "keyword";
	if (name === RESERVED_WORKFLOW_NAME) return "reserved";
	return undefined;
}

export const isWorkflowName = (name: string) =>
	workflowNameFault(name) === undefined;

export function suggestWorkflowName(taken: ReadonlySet<string>) {
	let suggestion = SUGGESTED_WORKFLOW_NAME;
	for (let count = 2; taken.has(suggestion); count += 1)
		suggestion = `${SUGGESTED_WORKFLOW_NAME}-${count}`;
	return suggestion;
}

export function suggestCopyName(name: string, taken: ReadonlySet<string>) {
	const stem = `${name}${COPY_SUFFIX}`;
	let suggestion = stem;
	for (let count = 2; taken.has(suggestion); count += 1)
		suggestion = `${stem}-${count}`;
	return suggestion;
}

export interface WorkflowRow {
	id: string;
	project: string;
	name: string;
	unsaved: boolean;
	// An unsaved draft whose name a stored workflow has too.
	nameTaken: boolean;
	run: WorkflowRun | null;
	updated: string | null;
}

export function workflowRows(
	project: string,
	stored: readonly Workflow[],
	drafts: Drafts,
): WorkflowRow[] {
	const storedNames = new Set(storedWorkflowNames(stored));
	const saved = stored.flatMap(({ name, version, latest_run }) =>
		version === null
			? []
			: [
					{
						id: name,
						project,
						name,
						unsaved: false,
						nameTaken: false,
						run: latest_run,
						updated: version.created_at,
					},
				],
	);
	const unsaved = unversionedDraftNames(drafts, project).map((name) => ({
		id: `unsaved/${name}`,
		project,
		name,
		unsaved: true,
		nameTaken: storedNames.has(name),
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
	switch (workflowNameFault(name)) {
		case "start":
			return t`Start with a lower-case letter.`;
		case "characters":
			return t`Use lower-case letters, digits and hyphens.`;
		case "hyphen":
			return t`Put a letter or digit on each side of every hyphen.`;
		case "keyword":
			return t`“${name}” is a Python keyword. Choose another name.`;
		case "reserved":
			return t`“${name}” is reserved. Choose another name.`;
	}
	if (taken.has(name))
		return t`This project already has a workflow named ${name}.`;
	return undefined;
}

export type DockTab = (typeof DOCK_TABS)[number];

export type EditorSearch = {
	tab?: DockTab;
	step?: string;
	// A function's name, selected in place of a step.
	function?: string;
	run?: string;
	version?: string;
	// Opens the unsaved draft of this name, not the stored workflow.
	draft?: true;
};

export function validateEditorSearch(
	search: Record<string, unknown>,
): EditorSearch {
	const { tab, step, function: fn, run, version, draft } = search;
	return {
		draft: draft === true || undefined,
		tab: DOCK_TABS.find((value) => value === tab),
		step: searchText(step),
		function: searchText(fn),
		run: searchText(run),
		version: searchText(version),
	};
}

interface EditorShowing {
	project: string;
	workflow: string;
	draft: boolean;
	cause: "enter" | "stay" | "preload";
}

// A move between workflows of the editor's route is a "stay", so the cause alone
// cannot say when the page starts showing another one.
let shownEditor: string | undefined;

const editorKey = ({ project, workflow, draft }: EditorShowing) =>
	JSON.stringify([project, workflow, draft]);

/**
 * Whether the editor's route reads the stored workflow afresh rather than from the
 * cache: on entering it, and on showing another workflow than the last one it read,
 * since another tab or person may have deleted or renamed it. Entering forgets what
 * was shown, so a failed read on entering is read again on Try again.
 */
export function readsAgain(showing: EditorShowing): boolean {
	if (showing.cause === "preload") return false;
	if (showing.cause === "enter") shownEditor = undefined;
	return editorKey(showing) !== shownEditor;
}

/**
 * Records what the editor's route shows once its read has succeeded, or forgets it
 * once a read has failed, so only the last successful match is read from the cache.
 */
export function markShown(showing: EditorShowing, succeeded = true): void {
	if (showing.cause === "preload") return;
	shownEditor = succeeded ? editorKey(showing) : undefined;
}

const TONE_BY_STEP: Record<string, StepTone> = {
	"workflow.load": "store",
	"workflow.solve": "link",
	"workflow.save": "storage-unit",
};

const TONE_BY_GROUP: Record<string, StepTone> = {
	Model: "brand",
	Calculate: "generator",
};

/** The colour of a step's icon: by its name for load, solve and save, else by its catalog group. */
export const stepTone = (step: string, group: string | null): StepTone =>
	(Object.hasOwn(TONE_BY_STEP, step) && TONE_BY_STEP[step]) ||
	(group !== null &&
		Object.hasOwn(TONE_BY_GROUP, group) &&
		TONE_BY_GROUP[group]) ||
	"faint";

/** The first of `stem`, `stem_2`, `stem_3`… that no input takes. */
export function nextInputName(
	variables: readonly { name: string }[],
	stem: string,
) {
	const taken = new Set(variables.map((variable) => variable.name));
	let name = stem;
	for (let count = 2; taken.has(name); count += 1) name = `${stem}_${count}`;
	return name;
}

const namedNetwork = (
	variable: WorkflowVariable | undefined,
): { project: string; name: string; framework: string } | undefined => {
	const held = variable?.default;
	if (
		variable?.type !== "NetworkRef" ||
		variable.framework === undefined ||
		typeof held !== "object" ||
		held === null ||
		Array.isArray(held) ||
		typeof held.project !== "string" ||
		typeof held.name !== "string"
	)
		return undefined;
	return {
		project: held.project,
		name: held.name,
		framework: variable.framework,
	};
};

const loadedInput = (form: WorkflowForm) => {
	for (const node of form.steps) {
		if (node.kind !== "step" || node.step !== "workflow.load") continue;
		const read = readReference(node.input);
		if (read?.kind === "var")
			return form.variables.find((variable) => variable.name === read.name);
	}
	return undefined;
};

/** The input that already holds the latest version of `picked`, which a pinned input does not. */
export const inputOfNetwork = (
	variables: readonly WorkflowVariable[],
	picked: { project: string; name: string; framework: string },
) =>
	variables.find((variable) => {
		const held = namedNetwork(variable);
		if (
			held?.project !== picked.project ||
			held.name !== picked.name ||
			held.framework !== picked.framework
		)
			return false;
		return (variable.default as { version_id?: unknown }).version_id == null;
	});

/** The network, at the version, the workflow's own Load step reads by default, which expressions complete against. */
export function workflowExpressionNetwork(
	form: WorkflowForm,
): ExpressionNetwork | undefined {
	const input = loadedInput(form);
	const network = namedNetwork(input);
	if (input === undefined || network === undefined) return undefined;
	const { version_id } = input.default as { version_id?: unknown };
	return {
		...network,
		version_id: typeof version_id === "string" ? version_id : null,
	};
}

/** The framework the workflow's steps work in: its Load step's network's, else its first network input's. */
export function workflowFramework(form: WorkflowForm): string | undefined {
	return (
		loadedInput(form)?.framework ??
		form.variables.find((variable) => variable.type === "NetworkRef")?.framework
	);
}

/** A new change's attribute: the first input field none changes, else a free name. */
export function nextAttribute(
	taken: readonly string[],
	attributes: readonly string[] | undefined,
): string {
	return (
		attributes?.find((name) => !taken.includes(name)) ??
		nextInputName(
			taken.map((name) => ({ name })),
			"p_nom",
		)
	);
}

/** Why the server would refuse `name` as the keyword of a change, as `validate_keyword_name` rules. */
export function attributeNameFault(
	name: string,
):
	| "reserved"
	| "keyword"
	| "identifier"
	| "unassignable"
	| "normalised"
	| undefined {
	if (name === "id") return "reserved";
	if (!/^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(name)) return "identifier";
	if (PYTHON_KEYWORDS.has(name) || PYTHON_CONSTANTS.has(name)) return "keyword";
	if (name === "__debug__") return "unassignable";
	if (name.normalize("NFKC") !== name) return "normalised";
	return undefined;
}

/**
 * A tree's keys: ↓ and ↑ move the focus between its treeitems, and Escape calls
 * `onEscape`. A key with a modifier, or one already handled, is left alone.
 */
export function moveInTree(
	event: KeyboardEvent<HTMLElement>,
	onEscape: () => void,
) {
	// A popover's keys bubble here through the portal.
	if (
		!(event.target instanceof Node) ||
		!event.currentTarget.contains(event.target)
	)
		return;
	if (
		event.defaultPrevented ||
		event.altKey ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey
	)
		return;
	if (event.key === "Escape") onEscape();
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
	const items = [
		...event.currentTarget.querySelectorAll<HTMLElement>("[role=treeitem]"),
	];
	const active = document.activeElement;
	const at = active instanceof HTMLElement ? items.indexOf(active) : -1;
	const next = items[at + (event.key === "ArrowDown" ? 1 : -1)];
	if (at === -1 || next === undefined) return;
	event.preventDefault();
	next.focus();
}
