import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { stepLabel } from "./step-list";

// The field reads the node above it, which is the key the form leaves out. A select
// reads an empty string as nothing chosen, so the key is a word.
export const THE_NODE_ABOVE = "the-node-above";

// The input of the pass, which a step of a loop's body reads wherever it sits.
export const THE_LOOP_INPUT = "the-loop-input";

const NETWORK_FIELD = "network";

// The key of a value the field cannot read, which no source of its own ever matches.
const UNREADABLE_PREFIX = "unreadable:";

/** One network a step's network argument can read. `value` is what the form holds, and
 * nothing where the step reads the node above it. */
export interface NetworkSource {
	key: string;
	label: string;
	value: WorkflowValue | undefined;
}

/** Each network the step `stepId` can read: the node above it, and the network each
 * earlier step of its own block answers. A network variable is not one of them, because
 * a variable holds a reference to a saved network and not the network itself. */
export function listNetworkSources(
	form: WorkflowForm,
	stepId: string,
	descriptions: Readonly<Record<string, WorkflowStepDescription>>,
): NetworkSource[] {
	const block = findBlockOf(form.steps, stepId);
	const before = block.before;
	const sources = before
		.filter((node) => node.kind === "step")
		.map((node) => buildSource(node, descriptions[node.step]))
		.filter((source) => source !== undefined);
	const above =
		before.length > 0 || block.isInsideLoop
			? [{ key: THE_NODE_ABOVE, label: "The node above", value: undefined }]
			: [];
	// The first node of a body reads the pass input as the node above it, so naming it
	// again would offer the same network twice.
	const loopInput =
		block.isInsideLoop && before.length > 0
			? [
					{
						key: THE_LOOP_INPUT,
						label: "The loop input, of this pass",
						value: { $loop_input: {} } as WorkflowValue,
					},
				]
			: [];
	return [...above, ...loopInput, ...sources];
}

/** The key of the source a value names, which is a key no source holds where the field
 * holds something it cannot read. */
export function readSourceKey(value: WorkflowValue | null | undefined): string {
	if (value == null) {
		return THE_NODE_ABOVE;
	}
	const held = value as {
		$output?: unknown;
		attributes?: unknown;
		$loop_input?: unknown;
	};
	if (held.$loop_input !== undefined) {
		return THE_LOOP_INPUT;
	}
	if (typeof held.$output !== "string") {
		return `${UNREADABLE_PREFIX}${JSON.stringify(value)}`;
	}
	const attributes = Array.isArray(held.attributes) ? held.attributes : [];
	return [held.$output, ...attributes].join(".");
}

function buildSource(
	node: WorkflowNode & { kind: "step" },
	description: WorkflowStepDescription | undefined,
): NetworkSource | undefined {
	const output = description?.output;
	if (output === undefined) {
		return undefined;
	}
	const name = description === undefined ? node.step : stepLabel(description);
	if (output.kind === "network") {
		return {
			key: node.id,
			label: `${name} (${node.id})`,
			value: { $output: node.id } as WorkflowValue,
		};
	}
	if (!holdsNetworkField(output)) {
		return undefined;
	}
	return {
		key: `${node.id}.${NETWORK_FIELD}`,
		label: `${name} (${node.id}), its network`,
		value: {
			$output: node.id,
			attributes: [NETWORK_FIELD],
		} as WorkflowValue,
	};
}

function holdsNetworkField(output: WorkflowStepValueType): boolean {
	return (
		output.kind === "model" &&
		(output.fields ?? []).some(
			(field) => field.name === NETWORK_FIELD && field.type.kind === "network",
		)
	);
}

interface Block {
	before: WorkflowNode[];
	isInsideLoop: boolean;
}

/** The nodes before `stepId` in the block that holds it. A loop's body reads the pass
 * before it, so its first step still has a node above it. */
function findBlockOf(
	nodes: readonly WorkflowNode[],
	stepId: string,
	isInsideLoop = false,
): Block {
	return (
		searchBlock(nodes, stepId, isInsideLoop) ?? { before: [], isInsideLoop }
	);
}

function searchBlock(
	nodes: readonly WorkflowNode[],
	stepId: string,
	isInsideLoop: boolean,
): Block | undefined {
	const at = nodes.findIndex(
		(node) => node.kind !== "finished_when" && node.id === stepId,
	);
	if (at >= 0) {
		return { before: nodes.slice(0, at), isInsideLoop };
	}
	for (const node of nodes) {
		if (node.kind !== "loop_until") {
			continue;
		}
		const held = searchBlock(node.body, stepId, true);
		if (held !== undefined) {
			return held;
		}
	}
	return undefined;
}
