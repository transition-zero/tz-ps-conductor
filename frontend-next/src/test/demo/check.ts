import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import { DEMO_STEPS } from "@/test/demo/steps";

const COMPONENT_TYPES = [
	"Bus",
	"Carrier",
	"Generator",
	"Line",
	"Link",
	"Load",
	"StorageUnit",
	"Store",
	"Transformer",
];

const PAIRS: Record<string, string> = { "(": ")", "[": "]" };

function checkExpression(text: string): string | undefined {
	const stack: string[] = [];
	let quote: string | undefined;
	for (const [index, character] of [...text].entries()) {
		if (quote !== undefined) {
			if (character === quote) quote = undefined;
			continue;
		}
		if (character === '"' || character === "'") quote = character;
		else if (PAIRS[character] !== undefined) stack.push(PAIRS[character]);
		else if (character === ")" || character === "]") {
			if (stack.pop() !== character)
				return `'${text}' does not parse: '${character}' at column ${index + 1} closes nothing`;
		}
	}
	if (quote !== undefined)
		return `'${text}' does not parse: a text is not closed`;
	if (stack.length > 0)
		return `'${text}' does not parse: expected '${stack.at(-1)}' at column ${text.length + 1}`;
	for (const match of text.matchAll(/\b([A-Z][A-Za-z]*)\b/g)) {
		const word = match[1] ?? "";
		if (!COMPONENT_TYPES.includes(word))
			return `'${word}' is not a component type on pypsa`;
	}
	if (text.trim() === "") return "an expression cannot be empty";
	return undefined;
}

interface Walk {
	seen: Set<string>;
	variables: Set<string>;
}

function readsOf(value: unknown, found: { vars: string[]; outputs: string[] }) {
	if (Array.isArray(value)) {
		for (const item of value) readsOf(item, found);
		return;
	}
	if (typeof value !== "object" || value === null) return;
	const held = value as Record<string, unknown>;
	if (typeof held.$var === "string") found.vars.push(held.$var);
	if (typeof held.$output === "string") found.outputs.push(held.$output);
	for (const field of Object.values(held)) readsOf(field, found);
}

function refuse(
	message: string,
	stepId: string | null,
	parameter: string | null,
	location: string,
): WorkflowRefusal {
	return { message, step_id: stepId, parameter, location };
}

function checkReads(
	value: unknown,
	walk: Walk,
	stepId: string,
	parameter: string | null,
	location: string,
): WorkflowRefusal | undefined {
	const found = { vars: [] as string[], outputs: [] as string[] };
	readsOf(value, found);
	const variable = found.vars.find((name) => !walk.variables.has(name));
	if (variable !== undefined)
		return refuse(
			`the workflow has no variable '${variable}'`,
			stepId,
			parameter,
			location,
		);
	const output = found.outputs.find((id) => !walk.seen.has(id));
	if (output !== undefined)
		return refuse(
			`no step '${output}' runs before '${stepId}'`,
			stepId,
			parameter,
			location,
		);
	return undefined;
}

function checkNodes(
	nodes: readonly WorkflowNode[],
	walk: Walk,
	path: string,
): WorkflowRefusal | undefined {
	for (const [index, node] of nodes.entries()) {
		const location = `${path}.${index}`;
		if (node.kind === "finished_when") {
			continue;
		}
		if (walk.seen.has(node.id))
			return refuse(
				`the id '${node.id}' names two nodes`,
				node.id,
				null,
				location,
			);
		if (node.kind === "step") {
			const step = DEMO_STEPS.find((held) => held.name === node.step);
			if (step === undefined)
				return refuse(
					`no step package announces '${node.step}'`,
					node.id,
					null,
					location,
				);
			const first = step.parameters[0];
			if (
				node.input === undefined &&
				first !== undefined &&
				first.is_required &&
				first.type.kind !== "network"
			)
				return refuse(
					`${step.label ?? step.name} needs a value for '${first.name}'`,
					node.id,
					first.name,
					`${location}.input`,
				);
			if (node.input !== undefined) {
				const refused = checkReads(
					node.input,
					walk,
					node.id,
					step.parameters[0]?.name ?? null,
					`${location}.input`,
				);
				if (refused) return refused;
			}
			for (const parameter of step.parameters.slice(1)) {
				const value = node.keywords?.[parameter.name];
				const at = `${location}.keywords.${parameter.name}`;
				if (
					parameter.is_required &&
					parameter.type.kind !== "attribute_changes" &&
					(value === undefined || value === null || value === "")
				)
					return refuse(
						`${step.label ?? step.name} needs a value for '${parameter.name}'`,
						node.id,
						parameter.name,
						at,
					);
				if (parameter.type.kind === "expression" && typeof value === "string") {
					const message = checkExpression(value);
					if (message !== undefined)
						return refuse(message, node.id, parameter.name, at);
				}
				const refused = checkReads(value, walk, node.id, parameter.name, at);
				if (refused) return refused;
			}
			if (step.name === "workflow.change") {
				const declared = new Set(step.parameters.map((held) => held.name));
				const changes = Object.keys(node.keywords ?? {}).filter(
					(name) => !declared.has(name),
				);
				if (changes.length === 0)
					return refuse(
						`the change of ${String(node.keywords?.component_type ?? "?")} names no attribute`,
						node.id,
						"attributes",
						`${location}.keywords`,
					);
			}
			walk.seen.add(node.id);
			continue;
		}
		walk.seen.add(node.id);
		if (node.kind === "condition") {
			const refused =
				checkReads(
					node.condition,
					walk,
					node.id,
					"condition",
					`${location}.condition`,
				) ??
				checkNodes(node.then, walk, `${location}.then`) ??
				checkNodes(node.otherwise, walk, `${location}.otherwise`);
			if (refused) return refused;
			continue;
		}
		const refused = checkNodes(node.body, walk, `${location}.body`);
		if (refused) return refused;
		if (node.kind === "loop_until") {
			const test = node.body.find((held) => held.kind === "finished_when");
			if (test === undefined || test.condition === null)
				return refuse(
					`the loop '${node.id}' has no finished-when test`,
					node.id,
					"condition",
					`${location}.body`,
				);
			const read = checkReads(
				test.condition,
				walk,
				node.id,
				"condition",
				`${location}.body`,
			);
			if (read) return read;
		}
	}
	return undefined;
}

/** The first refusal the fluent API would give the form, or undefined for none. */
export function checkForm(form: WorkflowForm): WorkflowRefusal | undefined {
	if (!/^[a-z][a-z0-9-]*$/.test(form.name))
		return refuse(
			`'${form.name}' cannot name a workflow: use lower-case letters, digits and hyphens`,
			null,
			null,
			"name",
		);
	return checkNodes(
		form.steps,
		{
			seen: new Set(),
			variables: new Set(form.variables.map((held) => held.name)),
		},
		"steps",
	);
}
