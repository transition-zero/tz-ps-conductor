import { OnLimit } from "@tz-ps-conductor/sdk/generated/model/onLimit";
import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { Button } from "#/ui/components/button";
import { FieldError } from "#/ui/components/field";
import { listNetworkSources } from "./network-sources";
import { stepLabel } from "./step-list";
import { StepValueField } from "./step-value-field";
import {
	listGapsOfStep,
	NEEDS_A_VALUE,
	type WorkflowGap,
} from "./workflow-gaps";
import { LOOP_FIELDS } from "./workflow-node-fields";
import { listNetworkVariables } from "./workflow-variables-panel";

const NO_SELECTION = "Pick a node to edit it.";
const READ_ONLY = "The editor does not edit this kind of node yet.";

export interface NodePanelProps {
	node: WorkflowNode | undefined;
	// The refusal the check answered, which belongs to one node and one of its parameters.
	refusal?: WorkflowRefusal;
	// Each required argument of the draft that has no value, over every node.
	gaps: readonly WorkflowGap[];
	// The draft itself, which says which networks a step can read.
	form: WorkflowForm;
	description: WorkflowStepDescription | undefined;
	// Every step the server lists, by its name, so a loop knows which of its own steps
	// answers whether the network is feasible.
	descriptions: Readonly<Record<string, WorkflowStepDescription>>;
	variables: readonly WorkflowVariable[];
	onKeyword: (name: string, value: WorkflowValue) => void;
	// The flattened entries of a `**` parameter: every keyword the step does not declare.
	onChanges: (declared: ReadonlySet<string>, value: WorkflowValue) => void;
	// Nothing takes the input key out, so the step reads the node above it again.
	onInput: (value: WorkflowValue | undefined) => void;
	onPasses: (value: WorkflowValue) => void;
	// What the loop does once it reaches its pass limit.
	onLimitReached: (onLimit: OnLimit) => void;
	// The loop's stop test: the output it reads, and the value it then gives.
	onFinishedWhen: (stepId: string) => void;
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
			<NodeRefusal refusal={props.refusal} node={node} />
			<NodeControls {...props} node={node} />
		</div>
	);
}

function NodeControls({
	node,
	description,
	descriptions,
	variables,
	onKeyword,
	onChanges,
	onInput,
	onPasses,
	onLimitReached,
	onFinishedWhen,
	refusal,
	gaps,
	form,
}: NodePanelProps & { node: WorkflowNode }) {
	if (node.kind === "loop_until") {
		return (
			<LoopControls
				node={node}
				descriptions={descriptions}
				onPasses={onPasses}
				onLimitReached={onLimitReached}
				onFinishedWhen={onFinishedWhen}
				refusal={readRefusal(refusal, node.id, "max_passes")}
			/>
		);
	}
	if (node.kind !== "step") {
		return <p className="text-muted-foreground text-sm">{READ_ONLY}</p>;
	}
	if (description === undefined) {
		return <p className="text-muted-foreground text-sm">{READ_ONLY}</p>;
	}
	const missing = listGapsOfStep(gaps, node.id);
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
					refusal={
						readRefusal(refusal, node.id, parameter.name) ??
						(missing.has(parameter.name) ? NEEDS_A_VALUE : undefined)
					}
					framework={readFramework(variables)}
					sources={listNetworkSources(form, node.id, descriptions)}
					value={readArgument(node, parameter, index, description)}
					onChange={(value) =>
						writeArgument(
							{ parameter, index, description, value: value as WorkflowValue },
							{ onInput, onKeyword, onChanges },
						)
					}
				/>
			))}
		</>
	);
}

const NO_STOPPING_STEP =
	"No step of this loop answers whether the network is feasible, so the loop has no test to stop on. Add a Solve step to the loop.";

const EMPTY_LOOP =
	"This loop holds no step, so it cannot stop. Add a step to the loop, then choose the step that stops it.";

function LoopControls({
	node,
	descriptions,
	onPasses,
	onLimitReached,
	onFinishedWhen,
	refusal,
}: {
	node: WorkflowLoopUntilNode;
	descriptions: Readonly<Record<string, WorkflowStepDescription>>;
	onPasses: (value: WorkflowValue) => void;
	onLimitReached: (onLimit: OnLimit) => void;
	onFinishedWhen: (stepId: string) => void;
	refusal: string | undefined;
}) {
	const held = findFinishedWhen(node);
	const steps = listStoppingStepIds(node, descriptions);
	const hasStep = node.body.some((part) => part.kind === "step");
	return (
		<>
			<StepValueField
				name="max_passes"
				label={LOOP_FIELDS.max_passes.label}
				hint={LOOP_FIELDS.max_passes.hint}
				type={{ kind: "integer", is_optional: false }}
				refusal={refusal}
				value={node.max_passes}
				onChange={(value) => onPasses(value as WorkflowValue)}
			/>
			<StepValueField
				name="on_limit"
				label={LOOP_FIELDS.on_limit.label}
				hint={LOOP_FIELDS.on_limit.hint}
				type={{
					kind: "enum",
					is_optional: false,
					allowed_values: [OnLimit.stop, OnLimit.continue],
				}}
				value={node.on_limit}
				onChange={(value) => onLimitReached(value as OnLimit)}
			/>
			<div className="flex flex-col gap-1">
				<p className="font-medium text-sm">Finished when</p>
				{steps.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						{hasStep ? NO_STOPPING_STEP : EMPTY_LOOP}
					</p>
				) : held === undefined ? (
					<p className="text-muted-foreground text-sm">
						The loop runs to its pass limit.
					</p>
				) : (
					<p className="text-sm">{describeFinishedWhen(held)}</p>
				)}
				{steps.map((stepId) => (
					<Button
						key={stepId}
						variant="outline"
						size="sm"
						className="self-start"
						onClick={() => onFinishedWhen(stepId)}
					>
						{held === undefined
							? "Add a finished-when test"
							: `Stop on ${stepId}`}
					</Button>
				))}
			</div>
		</>
	);
}

function findFinishedWhen(
	node: WorkflowLoopUntilNode,
): WorkflowFinishedWhenNode | undefined {
	return node.body.find((held) => held.kind === "finished_when");
}

/** The steps a loop can stop on: those whose output answers whether the network is
 * feasible, which is the test `set_finished_when` reads. A step such as `save` answers a
 * network reference and could never stop the loop. */
function listStoppingStepIds(
	node: WorkflowLoopUntilNode,
	descriptions: Readonly<Record<string, WorkflowStepDescription>>,
): string[] {
	return node.body
		.filter((held) => held.kind === "step")
		.filter((held) => answersFeasible(descriptions[held.step]))
		.map((held) => held.id);
}

function answersFeasible(
	description: WorkflowStepDescription | undefined,
): boolean {
	const output = description?.output;
	return (
		output?.kind === "model" &&
		(output.fields ?? []).some((field) => field.name === "is_feasible")
	);
}

function describeFinishedWhen(held: WorkflowFinishedWhenNode): string {
	const read = (held.condition as { $output?: string } | null)?.$output;
	return read === undefined
		? "A test the editor does not read"
		: `${read} is feasible`;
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

/** A refusal the builder put on the step and on no parameter belongs to the node itself,
 * so it shows above the controls rather than on one of them. */
function NodeRefusal({
	refusal,
	node,
}: {
	refusal: WorkflowRefusal | undefined;
	node: WorkflowNode;
}) {
	if (
		refusal === undefined ||
		node.kind === "finished_when" ||
		refusal.step_id !== node.id ||
		refusal.parameter !== null
	) {
		return null;
	}
	return <FieldError>{refusal.message}</FieldError>;
}

/** The framework an expression completes from. A workflow may hold network variables of
 * several frameworks, and an expression names no variable, so the first declared one
 * answers for the workflow. */
function readFramework(
	variables: readonly WorkflowVariable[],
): string | undefined {
	return listNetworkVariables(variables).find(
		(variable) => variable.framework != null,
	)?.framework;
}

/** The refusal belongs to one node and one of its parameters, so every other field
 * shows none. */
function readRefusal(
	refusal: WorkflowRefusal | undefined,
	stepId: string,
	parameter: string,
): string | undefined {
	if (refusal === undefined || refusal.step_id !== stepId) {
		return undefined;
	}
	return refusal.parameter === parameter ? refusal.message : undefined;
}

function readArgument(
	node: WorkflowNode,
	parameter: WorkflowStepParameter,
	index: number,
	description: WorkflowStepDescription,
): WorkflowValue {
	if (node.kind !== "step") {
		return null;
	}
	if (parameter.type.kind === "attribute_changes") {
		return readChanges(node, description);
	}
	const given = readGiven(node, parameter, index);
	return given === undefined ? (parameter.default ?? null) : given;
}

/** A keyword the step holds wins, null included, so a value the modeller cleared is not
 * read back as the default of the step. */
function readGiven(
	node: WorkflowStepNode,
	parameter: WorkflowStepParameter,
	index: number,
): WorkflowValue | undefined {
	if (node.keywords !== undefined && parameter.name in node.keywords) {
		return node.keywords[parameter.name] ?? null;
	}
	return index === 0 ? (node.input ?? undefined) : undefined;
}

/** A `**` parameter is flattened: each entry is a keyword of its own, under its own name,
 * as `bind_arguments` binds a call. So the changes are every keyword the step does not
 * declare. */
function readChanges(
	node: WorkflowStepNode,
	description: WorkflowStepDescription,
): WorkflowValue {
	const declared = listDeclaredNames(description);
	const held = Object.entries(node.keywords ?? {}).filter(
		([name]) => !declared.has(name),
	);
	return Object.fromEntries(held);
}

function listDeclaredNames(description: WorkflowStepDescription): Set<string> {
	return new Set(
		description.parameters
			.filter((held) => held.type.kind !== "attribute_changes")
			.map((held) => held.name),
	);
}

function writeArgument(
	written: {
		parameter: WorkflowStepParameter;
		index: number;
		description: WorkflowStepDescription;
		value: WorkflowValue;
	},
	panel: Pick<NodePanelProps, "onInput" | "onKeyword" | "onChanges">,
): void {
	const { parameter, index, description, value } = written;
	if (parameter.type.kind === "attribute_changes") {
		panel.onChanges(listDeclaredNames(description), value);
		return;
	}
	if (parameter.type.kind === "network") {
		panel.onInput(value ?? undefined);
		return;
	}
	if (index === 0 && !parameter.is_keyword_only) {
		panel.onInput(value);
		return;
	}
	panel.onKeyword(parameter.name, value);
}
