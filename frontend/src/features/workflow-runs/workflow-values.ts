import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";

type Value = WorkflowValue | undefined;

type ValueObject = { [key: string]: unknown };

const CHANGES = { $set: "=", $add: "+", $scale: "×" } as const;

const JOINS = { $all: " and ", $any: " or " } as const;

const OPERATORS = [
	{ key: "$subtract", sign: "-", precedence: 1 },
	{ key: "$divide", sign: "/", precedence: 2 },
] as const;

// A value with no operator binds more tightly than any operator.
const ATOM = 3;

// A key that starts with `$` marks a reference, a change, arithmetic or a condition; the
// server refuses a plain object that has one.
export function formatWorkflowValue(value: Value): string {
	if (Array.isArray(value)) {
		return `[${value.map((item) => formatWorkflowValue(item as Value)).join(", ")}]`;
	}
	if (typeof value !== "object" || value === null) {
		return JSON.stringify(value ?? null);
	}
	return formatReference(value) ?? formatObject(value);
}

function formatReference(value: ValueObject): string | undefined {
	if (typeof value.$var === "string") {
		return value.$var;
	}
	if (typeof value.$output === "string") {
		const attributes = Array.isArray(value.attributes) ? value.attributes : [];
		return [value.$output, ...attributes].join(".");
	}
	if ("$loop_input" in value) {
		return "loop input";
	}
	if ("$loop_item" in value) {
		return "loop item";
	}
	if ("$pass_number" in value) {
		return "pass number";
	}
	if ("$previous" in value) {
		return `previous(${formatWorkflowValue(value.$previous as Value)})`;
	}
	for (const [key, sign] of Object.entries(CHANGES)) {
		if (key in value) {
			return `${sign} ${formatWorkflowValue(value[key] as Value)}`;
		}
	}
	return formatArithmetic(value) ?? formatCondition(value);
}

function formatArithmetic(value: ValueObject): string | undefined {
	if ("$abs" in value) {
		return `abs(${formatWorkflowValue(value.$abs as Value)})`;
	}
	for (const { key, sign, precedence } of OPERATORS) {
		const sides = value[key];
		if (Array.isArray(sides)) {
			const [left, right] = sides;
			return `${formatBound(left, precedence)} ${sign} ${formatBound(right, precedence + 1)}`;
		}
	}
	return undefined;
}

function formatBound(value: unknown, leastPrecedence: number): string {
	const text = formatWorkflowValue(value as Value);
	const operator = isObject(value)
		? OPERATORS.find(({ key }) => key in value)
		: undefined;
	return (operator?.precedence ?? ATOM) < leastPrecedence ? `(${text})` : text;
}

function formatCondition(value: ValueObject): string | undefined {
	if (isObject(value.$compare)) {
		const { left, operator, right } = value.$compare;
		return `${formatWorkflowValue(left as Value)} ${String(operator)} ${formatWorkflowValue(right as Value)}`;
	}
	for (const [key, join] of Object.entries(JOINS)) {
		const parts = value[key];
		if (Array.isArray(parts)) {
			return parts.map(formatOperand).join(join);
		}
	}
	if ("$not" in value) {
		return `not ${formatOperand(value.$not)}`;
	}
	return undefined;
}

function formatOperand(value: unknown): string {
	const text = formatWorkflowValue(value as Value);
	return isObject(value) && ("$all" in value || "$any" in value)
		? `(${text})`
		: text;
}

function formatObject(value: ValueObject): string {
	const fields = Object.entries(value).map(
		([name, field]) => `${name}: ${formatWorkflowValue(field as Value)}`,
	);
	return `{${fields.join(", ")}}`;
}

function isObject(value: unknown): value is ValueObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface WorkflowReads {
	outputs: string[];
	isLoopInputRead: boolean;
}

export function listReads(values: readonly Value[]): WorkflowReads {
	const reads: WorkflowReads = { outputs: [], isLoopInputRead: false };
	for (const value of values) {
		collectReads(value, reads);
	}
	return reads;
}

function collectReads(value: unknown, reads: WorkflowReads) {
	if (Array.isArray(value)) {
		for (const item of value) {
			collectReads(item, reads);
		}
		return;
	}
	if (!isObject(value)) {
		return;
	}
	if (typeof value.$output === "string") {
		reads.outputs.push(value.$output);
	}
	if ("$loop_input" in value) {
		reads.isLoopInputRead = true;
	}
	for (const field of Object.values(value)) {
		collectReads(field, reads);
	}
}
