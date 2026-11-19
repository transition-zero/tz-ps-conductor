import type { WorkflowBranchesNode } from "@tz-ps-conductor/sdk/generated/model/workflowBranchesNode";
import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import type { WorkflowRunGraphStepDescriptions } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraphStepDescriptions";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	listGapsOfStep,
	NO_VALUE,
	type WorkflowGap,
} from "#/features/workflows/workflow-gaps";
import {
	LOOP_FIELDS,
	readFieldLabel,
} from "#/features/workflows/workflow-node-fields";
import type {
	FlowBox,
	FlowGroup,
	FlowItem,
	FlowLine,
	FlowLink,
	FlowNote,
} from "#/lib/flow/flow-layout";
import {
	enterLoop,
	findRunNode,
	markOpenable,
	markStatus,
	type RunPlace,
	type WorkflowStatuses,
} from "./workflow-statuses";
import { formatWorkflowValue, listReads } from "./workflow-values";

export interface WorkflowFlow {
	items: FlowItem[];
	links: FlowLink[];
}

// No step id holds a colon, so these ids cannot meet a step's.
const LOOP_INPUT = ":input";
const BRANCH_START = ":branch-start";
const FINISHED_WHEN = ":finished-when";
const EMPTY = ":empty";

const BRANCHES = [
	{ key: "then", title: "Then" },
	{ key: "otherwise", title: "Otherwise" },
] as const;

interface Scope {
	descriptions: WorkflowRunGraphStepDescriptions;
	// The id of the loop whose body holds the node.
	loop: string | undefined;
	run: RunPlace | undefined;
	// The one refusal the check answered, which names one node and may name one of its
	// parameters.
	refusal?: WorkflowRefusal;
	// Each required argument the draft gives no value, which the editor finds itself.
	gaps?: readonly WorkflowGap[];
}

interface BuiltItem<Item extends FlowItem> {
	item: Item;
	links: FlowLink[];
}

interface LoopFrame {
	id: string;
	title: string;
	lines: FlowLine[];
	body: readonly WorkflowNode[];
}

export function buildWorkflowFlow(
	form: WorkflowForm,
	descriptions: WorkflowRunGraphStepDescriptions,
	statuses?: WorkflowStatuses,
	marks?: { refusal?: WorkflowRefusal; gaps?: readonly WorkflowGap[] },
): WorkflowFlow {
	return buildColumn(form.steps, undefined, {
		descriptions,
		loop: undefined,
		run: statuses && { statuses, passes: [] },
		refusal: marks?.refusal,
		gaps: marks?.gaps,
	});
}

/** The marks the check's refusal puts on the node it names. */
function markRefusal(
	id: string,
	scope: Scope,
): { isRefused: true; refusedName?: string; reason: string } | undefined {
	const refusal = scope.refusal;
	if (refusal === undefined || refusal.step_id !== id) {
		return undefined;
	}
	return {
		isRefused: true,
		...(refusal.parameter != null && {
			refusedName: readFieldLabel(refusal.parameter),
		}),
		reason: refusal.message,
	};
}

function buildColumn(
	nodes: readonly WorkflowNode[],
	first: FlowItem | undefined,
	scope: Scope,
): WorkflowFlow {
	const items: FlowItem[] = first === undefined ? [] : [first];
	const links: FlowLink[] = [];
	for (const node of nodes) {
		const { item, links: inner } = buildItem(node, scope);
		const above = items.at(-1)?.id;
		links.push(...inner, ...listReadLinks(node, item.id, above, scope.loop));
		items.push(item);
	}
	return { items, links };
}

function buildItem(node: WorkflowNode, scope: Scope): BuiltItem<FlowItem> {
	switch (node.kind) {
		case "step":
			return { item: buildStep(node, scope), links: [] };
		case "loop_until":
			return buildLoopUntil(node, scope);
		case "for_each":
			return buildForEach(node, scope);
		case "condition":
			return buildCondition(node, scope);
		case "finished_when":
			return { item: buildFinishedWhen(node, scope), links: [] };
		case "branches":
			return buildBranches(node, scope);
	}
}

// A branch is a pass of the branches step, so it draws as a loop does, with a strip of
// branches rather than of passes. Only the labels differ.
function buildBranches(
	node: WorkflowBranchesNode,
	scope: Scope,
): BuiltItem<FlowGroup> {
	const start: FlowNote = {
		kind: "note",
		id: `${node.id}${BRANCH_START}`,
		label: "Branch start",
		title: "Branch start",
	};
	const branchesNode = findRunNode(scope.run, node.id);
	const branches = enterLoop(scope.run, branchesNode);
	const body = buildColumn(node.body, start, {
		...scope,
		loop: node.id,
		run: branches?.body,
	});
	const group: FlowGroup = {
		kind: "group",
		id: node.id,
		label: `Branches (${node.id})`,
		title: "Branches",
		aside: node.id,
		lines: buildBranchesLines(node),
		...(branches !== undefined && { strip: branches.strip }),
		columns: [body.items],
	};
	return { item: markStatus(group, branchesNode), links: body.links };
}

function buildBranchesLines(node: WorkflowBranchesNode): FlowLine[] {
	return [
		...Object.entries(node.over).map(([name, values]) => line(name, values)),
		...("start" in node ? [line("start", node.start)] : []),
		line("max_parallel", node.max_parallel),
	];
}

function buildStep(node: WorkflowStepNode, scope: Scope): FlowBox {
	const description = scope.descriptions[node.step];
	const title = description?.label ?? node.step;
	const gaps = listGapsOfStep(scope.gaps ?? [], node.id);
	const box: FlowBox = {
		kind: "box",
		...markRefusal(node.id, scope),
		...(gaps.size > 0 && { isRefused: true }),
		id: node.id,
		label: `${title} (${node.id})`,
		title,
		aside: node.id,
		lines: [
			...buildGivenLines(node, scope).filter((held) => !gaps.has(held.name)),
			...[...gaps].map((parameter) => ({
				name: parameter,
				value: NO_VALUE,
				isRefused: true,
			})),
		],
		...(description?.description != null && {
			description: description.description,
		}),
	};
	const found = findRunNode(scope.run, node.id);
	return markOpenable(markStatus(box, found), scope.run, found);
}

function buildLoopUntil(
	node: WorkflowLoopUntilNode,
	scope: Scope,
): BuiltItem<FlowGroup> {
	const lines = [
		line(LOOP_FIELDS.max_passes.label, node.max_passes),
		line(LOOP_FIELDS.on_limit.label, node.on_limit),
	];
	return buildLoop(
		{ id: node.id, title: "Loop until", lines, body: node.body },
		scope,
	);
}

function buildForEach(
	node: WorkflowForEachNode,
	scope: Scope,
): BuiltItem<FlowGroup> {
	const lines = [
		...("start" in node ? [line("start", node.start)] : []),
		line("items", node.items),
	];
	return buildLoop(
		{ id: node.id, title: "For each", lines, body: node.body },
		scope,
	);
}

function buildLoop(loop: LoopFrame, scope: Scope): BuiltItem<FlowGroup> {
	const input: FlowNote = {
		kind: "note",
		id: `${loop.id}${LOOP_INPUT}`,
		label: "Loop input",
		title: "Loop input",
	};
	const loopNode = findRunNode(scope.run, loop.id);
	const loopPasses = enterLoop(scope.run, loopNode);
	const body = buildColumn(loop.body, input, {
		...scope,
		loop: loop.id,
		run: loopPasses?.body,
	});
	const group: FlowGroup = {
		kind: "group",
		id: loop.id,
		label: `${loop.title} (${loop.id})`,
		title: loop.title,
		aside: loop.id,
		lines: loop.lines,
		...(loopPasses !== undefined && { strip: loopPasses.strip }),
		columns: [body.items],
	};
	return { item: markStatus(group, loopNode), links: body.links };
}

// The finished-when test has no id in the form, and its loop has at most one.
function buildFinishedWhen(
	node: WorkflowFinishedWhenNode,
	scope: Scope,
): FlowBox {
	return {
		kind: "box",
		isFixed: true,
		id: `${scope.loop}${FINISHED_WHEN}`,
		label: "Finished when",
		title: "Finished when",
		lines: [line("condition", node.condition), line("value", node.value)],
	};
}

function buildCondition(
	node: WorkflowConditionNode,
	scope: Scope,
): BuiltItem<FlowGroup> {
	const branches = BRANCHES.map((branch) => buildBranch(node, branch, scope));
	const group: FlowGroup = {
		kind: "group",
		id: node.id,
		label: `If (${node.id})`,
		title: "If",
		aside: node.id,
		lines: [line("condition", node.condition)],
		columns: branches.map(({ item }) => [item]),
	};
	return {
		item: markStatus(group, findRunNode(scope.run, node.id)),
		links: branches.flatMap(({ links }) => links),
	};
}

function buildBranch(
	condition: WorkflowConditionNode,
	{ key, title }: (typeof BRANCHES)[number],
	scope: Scope,
): BuiltItem<FlowGroup> {
	const id = `${condition.id}:${key}`;
	const steps = buildColumn(condition[key], undefined, scope);
	const empty: FlowNote = {
		kind: "note",
		id: `${id}${EMPTY}`,
		label: "No steps",
		title: "No steps",
	};
	return {
		item: {
			kind: "group",
			id,
			label: `${title} (${condition.id})`,
			title,
			columns: [steps.items.length > 0 ? steps.items : [empty]],
		},
		links: steps.links,
	};
}

function line(name: string, value: WorkflowValue | null | undefined): FlowLine {
	return { name, value: formatWorkflowValue(value ?? null) };
}

/** Each argument the node holds, under the name the step gives it. */
function buildGivenLines(node: WorkflowStepNode, scope: Scope): FlowLine[] {
	return [
		...("input" in node ? [line(readInputName(scope, node), node.input)] : []),
		...Object.entries(node.keywords ?? {}).map(([name, value]) =>
			line(name, value),
		),
	];
}

/** The step's own name for its first positional parameter, so a node names the argument
 * the server names in a refusal. */
function readInputName(scope: Scope, node: WorkflowStepNode): string {
	return scope.descriptions[node.step]?.parameters?.[0]?.name ?? "input";
}

function listReadLinks(
	node: WorkflowNode,
	id: string,
	above: string | undefined,
	loop: string | undefined,
): FlowLink[] {
	const reads = listReads(readValuesOf(node));
	const sources = new Set(reads.outputs);
	if (reads.isLoopInputRead && loop !== undefined) {
		sources.add(`${loop}${LOOP_INPUT}`);
	}
	sources.delete(above ?? "");
	return [...sources].map((from) => ({ from, to: id }));
}

function readValuesOf(
	node: WorkflowNode,
): (WorkflowValue | null | undefined)[] {
	switch (node.kind) {
		case "step":
			return [node.input, ...Object.values(node.keywords ?? {})];
		case "loop_until":
			return [node.max_passes];
		case "for_each":
			return [node.start, node.items];
		case "condition":
			return [node.condition];
		case "finished_when":
			return [node.condition, node.value];
		case "branches":
			return [node.start, node.max_parallel];
	}
}
