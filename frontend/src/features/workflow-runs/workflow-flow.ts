import type {
	FlowBox,
	FlowGroup,
	FlowItem,
	FlowLine,
	FlowLink,
	FlowNote,
} from "#/lib/flow/flow-layout";
import type { WorkflowConditionNode } from "#/sdk/generated/model/workflowConditionNode";
import type { WorkflowFinishedWhenNode } from "#/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "#/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "#/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "#/sdk/generated/model/workflowNode";
import type { WorkflowRunGraphStepDescriptions } from "#/sdk/generated/model/workflowRunGraphStepDescriptions";
import type { WorkflowStepNode } from "#/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "#/sdk/generated/model/workflowValue";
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
	links: FlowLink[];
	// The id of the loop whose body holds the node.
	loop: string | undefined;
}

export function buildWorkflowFlow(
	form: WorkflowForm,
	descriptions: WorkflowRunGraphStepDescriptions,
): WorkflowFlow {
	const scope: Scope = { descriptions, links: [], loop: undefined };
	const items = buildColumn(form.steps, undefined, scope);
	return { items, links: scope.links };
}

function buildColumn(
	nodes: readonly WorkflowNode[],
	first: FlowItem | undefined,
	scope: Scope,
): FlowItem[] {
	const items: FlowItem[] = first === undefined ? [] : [first];
	for (const node of nodes) {
		const item = buildItem(node, scope);
		linkReads(item.id, readValuesOf(node), items.at(-1)?.id, scope);
		items.push(item);
	}
	return items;
}

function buildItem(node: WorkflowNode, scope: Scope): FlowItem {
	switch (node.kind) {
		case "step":
			return buildStep(node, scope);
		case "loop_until":
			return buildLoop(node, scope);
		case "condition":
			return buildCondition(node, scope);
		case "finished_when":
			return buildFinishedWhen(node, scope);
	}
}

function buildStep(node: WorkflowStepNode, scope: Scope): FlowBox {
	const description = scope.descriptions[node.step];
	const title = description?.label ?? node.step;
	return {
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
}

function buildLoop(node: WorkflowLoopUntilNode, scope: Scope): FlowGroup {
	const input: FlowNote = {
		kind: "note",
		id: `${node.id}${LOOP_INPUT}`,
		label: "Loop input",
		title: "Loop input",
	};
	return {
		kind: "group",
		id: node.id,
		label: `Loop until (${node.id})`,
		title: "Loop until",
		aside: node.id,
		lines: [
			line("max_passes", node.max_passes),
			line("on_limit", node.on_limit),
		],
		columns: [buildColumn(node.body, input, { ...scope, loop: node.id })],
	};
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

function buildCondition(node: WorkflowConditionNode, scope: Scope): FlowGroup {
	return {
		kind: "group",
		id: node.id,
		label: `If (${node.id})`,
		title: "If",
		aside: node.id,
		lines: [line("condition", node.condition)],
		columns: BRANCHES.map((branch) => [buildBranch(node, branch, scope)]),
	};
}

function buildBranch(
	condition: WorkflowConditionNode,
	{ key, title }: (typeof BRANCHES)[number],
	scope: Scope,
): FlowGroup {
	const id = `${condition.id}:${key}`;
	const steps = buildColumn(condition[key], undefined, scope);
	const empty: FlowNote = {
		kind: "note",
		id: `${id}${EMPTY}`,
		label: "No steps",
		title: "No steps",
	};
	return {
		kind: "group",
		id,
		label: `${title} (${condition.id})`,
		title,
		columns: [steps.length > 0 ? steps : [empty]],
	};
}

function line(name: string, value: WorkflowValue | null | undefined): FlowLine {
	return { name, value: formatWorkflowValue(value ?? null) };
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

function linkReads(
	id: string,
	values: (WorkflowValue | null | undefined)[],
	above: string | undefined,
	scope: Scope,
) {
	const reads = listReads(values);
	const sources = new Set(reads.outputs);
	if (reads.isLoopInputRead && scope.loop !== undefined) {
		sources.add(`${scope.loop}${LOOP_INPUT}`);
	}
	sources.delete(above ?? "");
	for (const from of sources) {
		scope.links.push({ from, to: id });
	}
}
