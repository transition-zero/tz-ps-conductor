import { t } from "@lingui/core/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { i18n } from "@/i18n";

export type Reference =
	| { kind: "var"; name: string }
	| { kind: "param"; name: string }
	| { kind: "output"; step: string; attributes: string[] }
	| { kind: "loop_input" }
	| { kind: "loop_item" }
	| { kind: "pass_number" };

export type ChangeOperation = "$set" | "$add" | "$scale";

const CHANGE_OPERATIONS: readonly ChangeOperation[] = [
	"$set",
	"$add",
	"$scale",
];

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);

const NETWORK_REFERENCE_KEYS = new Set(["project", "name", "version_id"]);

type ValueObject = { [key: string]: unknown };

function isValueObject(value: unknown): value is ValueObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const hasOnly = (value: ValueObject, ...keys: string[]) =>
	Object.keys(value).every((key) => keys.includes(key));

export function readReference(value: unknown): Reference | undefined {
	if (!isValueObject(value)) return undefined;
	if (typeof value.$var === "string" && hasOnly(value, "$var"))
		return { kind: "var", name: value.$var };
	if (typeof value.$param === "string" && hasOnly(value, "$param"))
		return { kind: "param", name: value.$param };
	if (
		typeof value.$output === "string" &&
		hasOnly(value, "$output", "attributes")
	) {
		const attributes = "attributes" in value ? value.attributes : [];
		if (
			!Array.isArray(attributes) ||
			!attributes.every((name) => typeof name === "string")
		)
			return undefined;
		return { kind: "output", step: value.$output, attributes };
	}
	if ("$loop_input" in value && hasOnly(value, "$loop_input"))
		return { kind: "loop_input" };
	if ("$loop_item" in value && hasOnly(value, "$loop_item"))
		return { kind: "loop_item" };
	if ("$pass_number" in value && hasOnly(value, "$pass_number"))
		return { kind: "pass_number" };
	return undefined;
}

export function listReads(value: unknown): Reference[] {
	const reference = readReference(value);
	if (reference !== undefined) return [reference];
	if (Array.isArray(value)) return value.flatMap(listReads);
	return isValueObject(value) ? Object.values(value).flatMap(listReads) : [];
}

/** The value with every `$output` of `from` pointed at `to`. */
export function renameOutputReads<T>(value: T, from: string, to: string): T {
	if (Array.isArray(value))
		return value.map((item) => renameOutputReads(item, from, to)) as T;
	if (!isValueObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			key === "$output" && field === from
				? to
				: renameOutputReads(field, from, to),
		]),
	) as T;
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

export const isSameReference = (a: Reference, b: Reference) =>
	JSON.stringify(buildReferenceValue(a)) ===
	JSON.stringify(buildReferenceValue(b));

/** Typed text as the value it reads as: `true` or `false`, a number, else the text. */
export function readScalar(text: string): string | number | boolean {
	if (text === "true" || text === "false") return text === "true";
	const number = Number(text);
	return text.trim() !== "" && Number.isFinite(number) ? number : text;
}

export function readChange(
	value: unknown,
): { operation: ChangeOperation; operand: WorkflowValue } | undefined {
	if (!isValueObject(value)) return undefined;
	for (const operation of CHANGE_OPERATIONS) {
		if (operation in value && hasOnly(value, operation))
			return { operation, operand: value[operation] as WorkflowValue };
	}
	return undefined;
}

/** A change as its operation and operand; a bare value is a set. */
export const readChangeOf = (value: WorkflowValue | undefined) =>
	readChange(value) ?? { operation: "$set" as const, operand: value ?? null };

/**
 * The operand an add or scale keeps from a set, which the server takes only as a float:
 * a number, or a reference `readsNumber` holds, stays; anything else gives way to 0 or 1.
 */
export const operandFor = (
	operation: ChangeOperation,
	operand: WorkflowValue,
	readsNumber: (reference: Reference) => boolean,
): WorkflowValue => {
	if (operation === "$set" || typeof operand === "number") return operand;
	const reference = readReference(operand);
	if (reference !== undefined && readsNumber(reference)) return operand;
	return operation === "$add" ? 0 : 1;
};

const CHANGE_SIGNS = { $set: "=", $add: "+", $scale: "×" } as const;

// How tightly each form binds, as in Python: an operand that binds looser is bracketed.
const RANK = {
	or: 1,
	and: 2,
	not: 3,
	compare: 4,
	subtract: 5,
	divide: 6,
	prefix: 7,
	atom: 8,
} as const;

interface Written {
	text: string;
	rank: number;
}

const atom = (text: string): Written => ({ text, rank: RANK.atom });

// `above` is the least rank an operand may have and stay bare.
const operand = (value: unknown, above: number) => {
	const written = writeValue(value, true);
	return written.rank >= above ? written.text : `(${written.text})`;
};

const chain = (parts: unknown[], join: string, rank: number): Written => ({
	text: parts.map((part) => operand(part, rank)).join(` ${join} `),
	rank,
});

const pair = (parts: unknown, operator: string, rank: number): Written => {
	const [left, right] = Array.isArray(parts) ? parts : [];
	return {
		text: `${operand(left, rank)} ${operator} ${operand(right, rank + 1)}`,
		rank,
	};
};

// Below a millionth a fixed form would run to many zeros, or round a value to 0.
// In an expression a grouped 1,000 would read as a Python tuple.
const formatNumber = (value: number, useGrouping = true) =>
	i18n.number(
		value,
		value !== 0 && Math.abs(value) < 1e-6
			? { notation: "scientific", maximumSignificantDigits: 21 }
			: { maximumFractionDigits: 20, useGrouping },
	);

// `isCode` writes as Python would: quoted strings, ungrouped numbers, True/False/None.
function writeValue(value: unknown, isCode = false): Written {
	const text = (inner: unknown) => writeValue(inner, isCode).text;
	if (value === undefined) return atom("");
	if (value === null) return atom(isCode ? "None" : t`none`);
	if (typeof value === "boolean")
		return atom(isCode ? (value ? "True" : "False") : value ? t`yes` : t`no`);
	if (typeof value === "number") return atom(formatNumber(value, !isCode));
	if (typeof value === "string")
		return atom(isCode || value === "" ? JSON.stringify(value) : value);
	if (Array.isArray(value)) return atom(`[${value.map(text).join(", ")}]`);
	if (!isValueObject(value)) return atom(JSON.stringify(value));
	const reference = readReference(value);
	if (reference !== undefined) return atom(formatReference(reference));
	const change = readChange(value);
	if (change !== undefined)
		return atom(`${CHANGE_SIGNS[change.operation]} ${text(change.operand)}`);
	if (
		hasOnly(value, "$compare") &&
		isValueObject(value.$compare) &&
		hasOnly(value.$compare, "left", "operator", "right") &&
		"left" in value.$compare &&
		"right" in value.$compare &&
		typeof value.$compare.operator === "string" &&
		COMPARISON_OPERATORS.has(value.$compare.operator)
	) {
		const { left, operator, right } = value.$compare;
		return {
			text: `${operand(left, RANK.compare + 1)} ${operator} ${operand(right, RANK.compare + 1)}`,
			rank: RANK.compare,
		};
	}
	if (Array.isArray(value.$any) && hasOnly(value, "$any"))
		return chain(value.$any, t`or`, RANK.or);
	if (Array.isArray(value.$all) && hasOnly(value, "$all"))
		return chain(value.$all, t`and`, RANK.and);
	if ("$not" in value && hasOnly(value, "$not"))
		return {
			text: `${t`not`} ${operand(value.$not, RANK.not)}`,
			rank: RANK.not,
		};
	if ("$abs" in value && hasOnly(value, "$abs"))
		return atom(`abs(${operand(value.$abs, 0)})`);
	if ("$previous" in value && hasOnly(value, "$previous"))
		return {
			text: `${t`previous`} ${operand(value.$previous, RANK.prefix)}`,
			rank: RANK.prefix,
		};
	if ("$subtract" in value && hasOnly(value, "$subtract"))
		return pair(value.$subtract, "-", RANK.subtract);
	if ("$divide" in value && hasOnly(value, "$divide"))
		return pair(value.$divide, "/", RANK.divide);
	if (
		typeof value.project === "string" &&
		typeof value.name === "string" &&
		(value.version_id === undefined || typeof value.version_id === "string") &&
		Object.keys(value).every((key) => NETWORK_REFERENCE_KEYS.has(key))
	) {
		const network = `${value.project} / ${value.name}`;
		return atom(
			typeof value.version_id === "string"
				? t`${network} · version ${value.version_id}`
				: network,
		);
	}
	return atom(
		`{${Object.entries(value)
			.map(([name, field]) => `${name}: ${text(field)}`)
			.join(", ")}}`,
	);
}

/**
 * A workflow value as one line of text, as a modeller would write it, bracketed where
 * Python would need it. An explicit null reads "none"; undefined reads as nothing.
 * @example formatValue({ $output: "solve", attributes: ["network"] }) // "solve.network"
 */
export function formatValue(value: unknown, isCode = false): string {
	return writeValue(value, isCode).text;
}

export function formatReference(reference: Reference): string {
	switch (reference.kind) {
		case "var":
		case "param":
			return reference.name;
		case "output":
			return [reference.step, ...reference.attributes].join(".");
		case "loop_input":
			return t`loop input`;
		case "loop_item":
			return t`item`;
		case "pass_number":
			return t`pass`;
	}
}
