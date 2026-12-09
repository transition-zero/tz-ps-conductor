import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";

export type Reference =
	| { kind: "var"; name: string }
	| { kind: "output"; step: string; attributes: string[] }
	| { kind: "loop_input" }
	| { kind: "loop_item" }
	| { kind: "pass_number" }
	| { kind: "param"; name: string };

export type ChangeOperation = "$set" | "$add" | "$scale";

export const CHANGE_OPERATIONS: readonly ChangeOperation[] = [
	"$set",
	"$add",
	"$scale",
];

type ValueObject = { [key: string]: unknown };

export function isValueObject(value: unknown): value is ValueObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readReference(value: unknown): Reference | undefined {
	if (!isValueObject(value)) return undefined;
	if (typeof value.$var === "string") return { kind: "var", name: value.$var };
	if (typeof value.$output === "string") {
		const attributes = Array.isArray(value.attributes)
			? value.attributes.filter(
					(name): name is string => typeof name === "string",
				)
			: [];
		return { kind: "output", step: value.$output, attributes };
	}
	if ("$loop_input" in value) return { kind: "loop_input" };
	if ("$loop_item" in value) return { kind: "loop_item" };
	if ("$pass_number" in value) return { kind: "pass_number" };
	if (typeof value.$param === "string")
		return { kind: "param", name: value.$param };
	return undefined;
}

export function buildReferenceValue(reference: Reference): WorkflowValue {
	switch (reference.kind) {
		case "var":
			return { $var: reference.name };
		case "param":
			return { $param: reference.name };
		case "output":
			return reference.attributes.length > 0
				? { $output: reference.step, attributes: reference.attributes }
				: { $output: reference.step };
		default:
			return { [`$${reference.kind}`]: {} };
	}
}

export function isSameReference(left: Reference, right: Reference): boolean {
	return (
		JSON.stringify(buildReferenceValue(left)) ===
		JSON.stringify(buildReferenceValue(right))
	);
}

export function readChange(
	value: unknown,
): { operation: ChangeOperation; operand: WorkflowValue } | undefined {
	if (!isValueObject(value)) return undefined;
	for (const operation of CHANGE_OPERATIONS) {
		if (operation in value)
			return { operation, operand: value[operation] as WorkflowValue };
	}
	return undefined;
}

const CHANGE_SIGNS = { $set: "=", $add: "+", $scale: "×" } as const;
const JOINS = { $all: " and ", $any: " or " } as const;

/**
 * A workflow value as one line of text, as a modeller would write it.
 * @example formatValue({ $output: "solve", attributes: ["network"] }) // "solve.network"
 */
export function formatValue(value: unknown): string {
	if (value === undefined) return "";
	if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
	if (!isValueObject(value)) {
		return typeof value === "string" ? value : JSON.stringify(value);
	}
	const reference = readReference(value);
	if (reference !== undefined) return formatReference(reference);
	const change = readChange(value);
	if (change !== undefined)
		return `${CHANGE_SIGNS[change.operation]} ${formatValue(change.operand)}`;
	if (isValueObject(value.$compare)) {
		const { left, operator, right } = value.$compare;
		return `${formatValue(left)} ${String(operator)} ${formatValue(right)}`;
	}
	for (const [key, join] of Object.entries(JOINS)) {
		const parts = value[key];
		if (Array.isArray(parts)) return parts.map(formatValue).join(join);
	}
	if ("$not" in value) return `not ${formatValue(value.$not)}`;
	if ("$abs" in value) return `abs(${formatValue(value.$abs)})`;
	if ("$previous" in value) return `previous ${formatValue(value.$previous)}`;
	if (Array.isArray(value.$subtract)) {
		const [left, right] = value.$subtract;
		return `${formatValue(left)} - ${formatValue(right)}`;
	}
	if (Array.isArray(value.$divide)) {
		const [left, right] = value.$divide;
		return `${formatValue(left)} / ${formatValue(right)}`;
	}
	if (typeof value.project === "string" && typeof value.name === "string")
		return `${value.project} / ${value.name}`;
	return `{${Object.entries(value)
		.map(([name, field]) => `${name}: ${formatValue(field)}`)
		.join(", ")}}`;
}

export function formatReference(reference: Reference): string {
	switch (reference.kind) {
		case "var":
			return reference.name;
		case "output":
			return [reference.step, ...reference.attributes].join(".");
		case "loop_input":
			return "loop input";
		case "loop_item":
			return "item";
		case "pass_number":
			return "pass";
		case "param":
			return reference.name;
	}
}

/** Every step id a value reads through `$output`, however deep. */
export function listOutputReads(value: unknown): string[] {
	const found: string[] = [];
	const visit = (held: unknown) => {
		if (Array.isArray(held)) {
			for (const item of held) visit(item);
			return;
		}
		if (!isValueObject(held)) return;
		if (typeof held.$output === "string") found.push(held.$output);
		for (const field of Object.values(held)) visit(field);
	};
	visit(value);
	return found;
}

/** The value with every `$output` of `from` pointed at `to`. */
export function renameOutputReads<T>(value: T, from: string, to: string): T {
	if (Array.isArray(value))
		return value.map((item) => renameOutputReads(item, from, to)) as T;
	if (!isValueObject(value)) return value;
	const renamed: ValueObject = {};
	for (const [key, field] of Object.entries(value)) {
		renamed[key] =
			key === "$output" && field === from
				? to
				: renameOutputReads(field, from, to);
	}
	return renamed as T;
}
