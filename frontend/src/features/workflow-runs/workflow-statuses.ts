import type {
	FlowBox,
	FlowDot,
	FlowGroup,
	FlowStrip,
} from "#/lib/flow/flow-layout";
import type { WorkflowRunNode } from "#/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "#/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "#/sdk/generated/model/workflowRunPass";
import { describeNodeStatus } from "./workflow-run-status";

export interface WorkflowStatuses {
	nodes: WorkflowRunNodes;
	// The pass of each loop that the modeller selected, by the step key of the loop.
	selected: Readonly<Record<string, number>>;
	onSelect: (loopKey: string, pass: number) => void;
}

// The shown pass of each loop around a node, the outer loop first.
export interface RunPlace {
	statuses: WorkflowStatuses;
	passes: readonly number[];
}

export interface LoopPasses {
	strip: FlowStrip;
	body: RunPlace;
}

export function findRunNode(
	place: RunPlace | undefined,
	stepId: string,
): WorkflowRunNode | undefined {
	return place?.statuses.nodes.nodes.find(
		(node) =>
			node.step_id === stepId && isSamePasses(node.passes, place.passes),
	);
}

export function markStatus<Item extends FlowBox | FlowGroup>(
	item: Item,
	node: WorkflowRunNode | undefined,
): Item {
	if (node === undefined) {
		return item;
	}
	const reason =
		node.detail === null ? [] : [{ name: "reason", value: node.detail }];
	return {
		...item,
		status: describeNodeStatus(node.status),
		lines: [...(item.lines ?? []), ...reason],
	};
}

export function enterLoop(
	place: RunPlace | undefined,
	loop: WorkflowRunNode | undefined,
): LoopPasses | undefined {
	if (place === undefined || loop === undefined) {
		return undefined;
	}
	const { nodes, selected, onSelect } = place.statuses;
	const passes = nodes.passes.filter((pass) => pass.loop_key === loop.step_key);
	const shown = choosePass(passes, selected[loop.step_key]);
	if (shown === undefined) {
		return undefined;
	}
	return {
		strip: buildStrip(passes, shown, (pass) => onSelect(loop.step_key, pass)),
		body: { statuses: place.statuses, passes: [...place.passes, shown] },
	};
}

// A pass that runs is always the last pass of its loop.
function choosePass(
	passes: readonly WorkflowRunPass[],
	selected: number | undefined,
): number | undefined {
	const numbers = passes.map(passNumber);
	return selected !== undefined && numbers.includes(selected)
		? selected
		: numbers.at(-1);
}

function buildStrip(
	passes: readonly WorkflowRunPass[],
	shown: number,
	select: (pass: number) => void,
): FlowStrip {
	return {
		label: "Passes",
		dots: passes.map((pass) => buildDot(pass, shown)),
		onSelect: (id) => select(Number(id)),
	};
}

function buildDot(pass: WorkflowRunPass, shown: number): FlowDot {
	const number = passNumber(pass);
	const { tone, text, isPulsing } = describeNodeStatus(pass.status);
	return {
		id: String(number),
		label: `Pass ${number}: ${text}`,
		tone,
		isPulsing,
		isSelected: number === shown,
	};
}

function passNumber(pass: WorkflowRunPass): number {
	return pass.passes.at(-1) ?? 0;
}

function isSamePasses(
	left: readonly number[],
	right: readonly number[],
): boolean {
	return (
		left.length === right.length &&
		left.every((pass, index) => pass === right[index])
	);
}
