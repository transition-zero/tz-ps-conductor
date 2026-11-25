import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import {
	isCall,
	readWireFunctions,
	type WireFunction,
} from "@/test/demo/functions";
import { DEMO_STEPS } from "@/test/demo/steps";

// The refusals mirror what `workflows:check` answers on a real server, word for word
// where it was read: an expression's position counts from 0.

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
				return `which has a syntax error at position ${index}: Expected an operand, but found \`${character}\`.`;
		}
	}
	if (quote !== undefined || stack.length > 0)
		return `which has a syntax error at position ${text.length}: Expected \`,\` or \`${stack.at(-1) ?? quote}\`, but found the end.`;
	for (const match of text.matchAll(/\b([A-Z][A-Za-z]*)\b/g)) {
		const word = match[1] ?? "";
		if (!COMPONENT_TYPES.includes(word))
			return `which is refused on PyPSA at position ${match.index}: PyPSA has no component type \`${word}\`.`;
	}
	return undefined;
}

interface Walk {
	seen: Set<string>;
	variables: Set<string>;
	functions: WireFunction[];
	// The type the node before gives, as the server names it; none at the top.
	flowing: string | undefined;
}

function typeName(type: WorkflowStepValueType): string {
	if (type.fields?.some((field) => field.name === "network"))
		return "SolveResult";
	return (
		{
			network: "Network",
			network_ref: "NetworkRef",
			number: "float",
			integer: "int",
			boolean: "bool",
			string: "str",
		}[type.kind as string] ?? "object"
	);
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
			`step '${stepId}', argument '${parameter}', reads the variable '${variable}', which the workflow does not declare`,
			stepId,
			parameter,
			location,
		);
	const output = found.outputs.find((id) => !walk.seen.has(id));
	if (output !== undefined)
		return refuse(
			`step '${stepId}', argument '${parameter}', reads the output of '${output}', but no step before it has that id at its level or a level that holds it`,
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
		const call: unknown = node;
		if (isCall(call)) {
			const called = walk.functions.find((held) => held.id === call.function);
			if (called === undefined)
				return refuse(
					`the call '${call.id}' names no function '${call.function}'`,
					call.id,
					null,
					location,
				);
			for (const [at, parameter] of called.parameters.entries()) {
				if (at === 0 && parameter.type === "Network") continue;
				const value = call.arguments?.[parameter.name];
				if (
					parameter.default === undefined &&
					(value === undefined || value === null)
				)
					return refuse(
						`call '${call.id}': missing a required argument: '${parameter.name}'`,
						call.id,
						parameter.name,
						location,
					);
				const refused = checkReads(
					value,
					walk,
					call.id,
					parameter.name,
					location,
				);
				if (refused) return refused;
			}
			walk.seen.add(call.id);
			walk.flowing = "Network";
			continue;
		}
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
					`step '${node.id}': missing a required argument: '${first.name}'`,
					node.id,
					null,
					location,
				);
			if (
				node.input === undefined &&
				first?.type.kind === "network" &&
				walk.flowing !== undefined &&
				walk.flowing !== "Network"
			)
				return refuse(
					`step '${node.id}', argument '${first.name}', reads ${walk.flowing}, which is not Network`,
					node.id,
					first.name,
					location,
				);
			if (node.input !== undefined) {
				const refused = checkReads(
					node.input,
					walk,
					node.id,
					first?.name ?? null,
					location,
				);
				if (refused) return refused;
			}
			for (const parameter of step.parameters.slice(1)) {
				const value = node.keywords?.[parameter.name];
				if (
					parameter.is_required &&
					parameter.type.kind !== "attribute_changes" &&
					(value === undefined || value === null)
				)
					return refuse(
						`step '${node.id}': missing a required argument: '${parameter.name}'`,
						node.id,
						null,
						location,
					);
				if (parameter.type.kind === "expression" && typeof value === "string") {
					const reason = checkExpression(value);
					if (reason !== undefined)
						return refuse(
							`step '${node.id}', argument '${parameter.name}', holds '${value}', ${reason}`,
							node.id,
							parameter.name,
							location,
						);
				}
				const refused = checkReads(
					value,
					walk,
					node.id,
					parameter.name,
					location,
				);
				if (refused) return refused;
			}
			walk.seen.add(node.id);
			walk.flowing = typeName(step.output);
			continue;
		}
		walk.seen.add(node.id);
		const before = walk.flowing;
		if (node.kind === "call") continue;
		if (node.kind === "condition") {
			const refused =
				checkReads(node.condition, walk, node.id, "condition", location) ??
				checkNodes(
					node.then,
					{ ...walk, flowing: before },
					`${location}.then`,
				) ??
				checkNodes(
					node.otherwise,
					{ ...walk, flowing: before },
					`${location}.otherwise`,
				);
			if (refused) return refused;
			walk.flowing = "Network";
			continue;
		}
		if (node.kind === "for_each" && Array.isArray(node.items))
			return refuse(
				`the loop '${node.id}' takes ${JSON.stringify(node.items).replaceAll(",", ", ")} as its items, which is not a reference: Var(...), Output(...), LoopInput() or LoopItem()`,
				null,
				null,
				location,
			);
		if (node.kind === "for_each" && node.items === null)
			return refuse(
				`the loop '${node.id}' takes no items`,
				node.id,
				null,
				location,
			);
		const body = { ...walk, flowing: "Network" };
		const refused = checkNodes(node.body, body, `${location}.body`);
		walk.flowing = "Network";
		if (refused) return refused;
		if (node.kind === "loop_until") {
			const test = node.body.find((held) => held.kind === "finished_when");
			if (test === undefined || test.condition === null)
				return refuse(
					`the body of the loop '${node.id}' calls no set_finished_when, so it cannot stop`,
					node.id,
					null,
					location,
				);
			const read = checkReads(
				test.condition,
				walk,
				node.id,
				"condition",
				location,
			);
			if (read) return read;
		}
	}
	return undefined;
}

/** The first refusal the fluent API would give the form, or undefined for none. */
export function checkForm(form: WorkflowForm): WorkflowRefusal | undefined {
	const badVariable = form.variables.findIndex(
		(variable) => !/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(variable.name),
	);
	if (badVariable !== -1)
		return refuse(
			`the variable name '${form.variables[badVariable]?.name}' must match [a-z][a-z0-9]*(_[a-z0-9]+)*, for example 'step_mw'`,
			null,
			null,
			`variables.${badVariable}`,
		);
	const functions = readWireFunctions(form);
	for (const [at, held] of functions.entries()) {
		if (held.name === form.name)
			return refuse(
				`the function '${held.name}' would take the name '${held.name.replaceAll("-", "_")}' in the generated module, which the workflow '${form.name}' holds`,
				null,
				null,
				`functions.${at}`,
			);
		let withDefault: string | undefined;
		for (const parameter of held.parameters) {
			if (parameter.name === "id")
				return refuse(
					"the parameter name 'id' is the keyword that run_function takes",
					null,
					null,
					`functions.${at}`,
				);
			if (withDefault !== undefined && parameter.default === undefined)
				return refuse(
					`the parameter '${parameter.name}' has no default, so it must come before '${withDefault}', which has one`,
					null,
					null,
					`functions.${at}`,
				);
			if (parameter.default !== undefined) withDefault ??= parameter.name;
		}
		const refused = checkNodes(
			held.steps,
			{
				seen: new Set(),
				flowing: held.parameters[0]?.type === "Network" ? "Network" : undefined,
				variables: new Set(),
				functions,
			},
			`functions.${at}.steps`,
		);
		if (refused) return refused;
	}
	return checkNodes(
		form.steps,
		{
			seen: new Set(),
			flowing: undefined,
			variables: new Set(form.variables.map((held) => held.name)),
			functions,
		},
		"steps",
	);
}
