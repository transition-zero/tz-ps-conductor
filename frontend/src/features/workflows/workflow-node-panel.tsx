import type { WorkflowNode } from "@tz-ps-composer/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-composer/sdk/generated/model/workflowStepDescription";
import type { WorkflowValue } from "@tz-ps-composer/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { Button } from "#/ui/components/button";
import { stepLabel } from "./step-list";
import { StepValueField } from "./step-value-field";
import { listNetworkVariables } from "./workflow-variables-panel";

const NO_SELECTION = "Pick a node to edit it.";
const READ_ONLY = "The editor does not edit this kind of node yet.";

export interface NodePanelProps {
	node: WorkflowNode | undefined;
	description: WorkflowStepDescription | undefined;
	variables: readonly WorkflowVariable[];
	onKeyword: (name: string, value: WorkflowValue) => void;
	onInput: (value: WorkflowValue) => void;
	onPasses: (value: WorkflowValue) => void;
	onRemove: () => void;
}

export function WorkflowNodePanel(props: NodePanelProps) {
	const { node } = props;
	if (node === undefined) {
		return <p className="text-muted-foreground text-sm">{NO_SELECTION}</p>;
	}
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="font-medium text-sm">
					{titleOf(node, props.description)}
				</p>
				<Button variant="ghost" size="sm" onClick={props.onRemove}>
					Remove
				</Button>
			</div>
			<NodeControls {...props} node={node} />
		</div>
	);
}

function NodeControls({
	node,
	description,
	variables,
	onKeyword,
	onInput,
	onPasses,
}: NodePanelProps & { node: WorkflowNode }) {
	if (node.kind === "loop_until") {
		return (
			<StepValueField
				name="max_passes"
				label="Pass limit"
				type={{ kind: "integer", is_optional: false }}
				value={node.max_passes}
				onChange={(value) => onPasses(value as WorkflowValue)}
			/>
		);
	}
	if (node.kind !== "step") {
		return <p className="text-muted-foreground text-sm">{READ_ONLY}</p>;
	}
	if (description === undefined) {
		return <p className="text-muted-foreground text-sm">{READ_ONLY}</p>;
	}
	return (
		<>
			{description.parameters.map((parameter, index) => (
				<StepValueField
					key={parameter.name}
					name={parameter.name}
					label={parameter.name}
					type={parameter.type}
					references={listNetworkVariables(variables).map(
						(variable) => variable.name,
					)}
					value={readArgument(node, parameter.name, index)}
					onChange={(value) =>
						index === 0 && !parameter.is_keyword_only
							? onInput(value as WorkflowValue)
							: onKeyword(parameter.name, value as WorkflowValue)
					}
				/>
			))}
		</>
	);
}

function titleOf(
	node: WorkflowNode,
	description: WorkflowStepDescription | undefined,
): string {
	if (node.kind === "finished_when") {
		return "Finished when";
	}
	if (node.kind === "loop_until") {
		return `Loop until (${node.id})`;
	}
	const name = description === undefined ? node.id : stepLabel(description);
	return `${name} (${node.id})`;
}

function readArgument(
	node: WorkflowNode,
	name: string,
	index: number,
): WorkflowValue {
	if (node.kind !== "step") {
		return null;
	}
	if (index === 0 && node.keywords?.[name] === undefined) {
		return node.input ?? null;
	}
	return node.keywords?.[name] ?? null;
}
