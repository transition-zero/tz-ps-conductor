import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRunGraphStepDescriptions } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraphStepDescriptions";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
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
}

interface BuiltItem<Item extends FlowItem> {
	item: Item;
	links: FlowLink[];
}

export function buildWorkflowFlow(
	form: WorkflowForm,
	descriptions: WorkflowRunGraphStepDescriptions,
	statuses?: WorkflowStatuses,
): WorkflowFlow {
	return buildColumn(form.steps, undefined, {
		descriptions,
		loop: undefined,
		run: statuses && { statuses, passes: [] },
	});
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
			return buildLoop(node, scope);
		case "condition":
			return buildCondition(node, scope);
		case "finished_when":
			return { item: buildFinishedWhen(node, scope), links: [] };
	}
}

function buildStep(node: WorkflowStepNode, scope: Scope): FlowBox {
	const description = scope.descriptions[node.step];
	const title = description?.label ?? node.step;
	const box: FlowBox = {
		kind: "box",
		id: node.id,
		label: `${title} (${node.id})`,
		title,
		aside: node.id,
		lines: [
			...("input" in node ? [line("input", node.input)] : []),
			...Object.entries(node.keywords ?? {}).map(([name, value]) =>
				line(name, value),
			),
		],
		...(description?.description != null && {
			description: description.description,
		}),
	};
	const found = findRunNode(scope.run, node.id);
	return markOpenable(markStatus(box, found), scope.run, found);
}

function buildLoop(
	node: WorkflowLoopUntilNode,
	scope: Scope,
): BuiltItem<FlowGroup> {
	const input: FlowNote = {
		kind: "note",
		id: `${node.id}${LOOP_INPUT}`,
		label: "Loop input",
		title: "Loop input",
	};
	const loopNode = findRunNode(scope.run, node.id);
	const loopPasses = enterLoop(scope.run, loopNode);
	const body = buildColumn(node.body, input, {
		...scope,
		loop: node.id,
		run: loopPasses?.body,
	});
	const group: FlowGroup = {
		kind: "group",
		id: node.id,
		label: `Loop until (${node.id})`,
		title: "Loop until",
		aside: node.id,
		lines: [
			line("max_passes", node.max_passes),
			line("on_limit", node.on_limit),
		],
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
		case "condition":
			return [node.condition];
		case "finished_when":
			return [node.condition, node.value];
	}
}
