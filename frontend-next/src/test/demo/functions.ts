import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";

// The demo's own shape of a workflow's functions, which no real server takes yet.

export interface WireParameter {
	name: string;
	type: string;
	default?: unknown;
}

export interface WireFunction {
	id: string;
	name: string;
	parameters: WireParameter[];
	steps: WorkflowNode[];
	result: unknown;
}

export type WireCall = WorkflowCallNode;

export function readWireFunctions(form: WorkflowForm): WireFunction[] {
	return (form as { functions?: WireFunction[] }).functions ?? [];
}

export function isCall(node: unknown): node is WireCall {
	return (
		typeof node === "object" &&
		node !== null &&
		(node as { kind?: unknown }).kind === "call"
	);
}

/** The function's steps with each `$param` read put as the call gave it. */
export function substitute(held: WireFunction, call: WireCall): WorkflowNode[] {
	const values: Record<string, unknown> = {};
	for (const parameter of held.parameters)
		values[parameter.name] =
			call.arguments?.[parameter.name] ?? parameter.default ?? null;
	const visit = (value: unknown): unknown => {
		if (Array.isArray(value)) return value.map(visit);
		if (typeof value !== "object" || value === null) return value;
		const object = value as Record<string, unknown>;
		if (typeof object.$param === "string") return values[object.$param] ?? null;
		return Object.fromEntries(
			Object.entries(object).map(([key, field]) => [key, visit(field)]),
		);
	};
	return visit(held.steps) as WorkflowNode[];
}

export function readResultId(held: WireFunction): string | undefined {
	const result = held.result as { $output?: unknown } | null;
	return typeof result?.$output === "string" ? result.$output : undefined;
}
