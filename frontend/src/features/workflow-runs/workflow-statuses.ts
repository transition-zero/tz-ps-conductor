import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type {
	FlowBox,
	FlowDot,
	FlowGroup,
	FlowStrip,
} from "#/lib/flow/flow-layout";
import { describeNodeStatus } from "./workflow-run-status";
import { formatWorkflowValue } from "./workflow-values";

// A loop with no pass yet gives its body for pass 1 in `nodes`.
const FIRST_PASS = 1;

export interface WorkflowStatuses {
	nodes: WorkflowRunNodes;
	// The pass of each loop that the modeller selected, by the step key of the loop.
	selected: Readonly<Record<string, number>>;
	onSelect: (loopKey: string, pass: number) => void;
	// The step whose output is shown beside the graph, and what opens another.
	openStepKey?: string;
	onOpenStep?: (stepKey: string) => void;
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
	return {
		...item,
		status: describeNodeStatus(node.status),
		...(node.detail !== null && { reason: node.detail }),
	};
}

export function markOpenable<Item extends FlowBox>(
	item: Item,
	place: RunPlace | undefined,
	node: WorkflowRunNode | undefined,
): Item {
	const statuses = place?.statuses;
	if (statuses?.onOpenStep === undefined || node === undefined) {
		return item;
	}
	const stepKey = node.step_key;
	return {
		...item,
		onOpen: () => statuses.onOpenStep?.(stepKey),
		isOpen: statuses.openStepKey === stepKey,
	};
}

export function enterLoop(
	place: RunPlace | undefined,
	loopNode: WorkflowRunNode | undefined,
): LoopPasses | undefined {
	if (place === undefined || loopNode === undefined) {
		return undefined;
	}
	const { nodes, selected, onSelect } = place.statuses;
	const loopKey = loopNode.step_key;
	const passes = nodes.passes.filter((pass) => pass.loop_key === loopKey);
	const shown = choosePass(passes, selected[loopKey]);
	return {
		strip: buildStrip(passes, shown, (pass) => onSelect(loopKey, pass)),
		body: { statuses: place.statuses, passes: [...place.passes, shown] },
	};
}

// A pass that runs is always the last pass of its loop.
function choosePass(
	passes: readonly WorkflowRunPass[],
	selected: number | undefined,
): number {
	const numbers = passes.map(passNumber);
	if (selected !== undefined && numbers.includes(selected)) {
		return selected;
	}
	return numbers.at(-1) ?? FIRST_PASS;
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
		label: `${passName(pass)}: ${text}`,
		tone,
		isPulsing,
		isSelected: number === shown,
	};
}

function passName(pass: WorkflowRunPass): string {
	const name = `Pass ${passNumber(pass)}`;
	return pass.item === null
		? name
		: `${name} (${formatWorkflowValue(pass.item)})`;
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
