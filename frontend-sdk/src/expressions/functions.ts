import table from "./generated/functions.json";

export const FUNCTION_TABLE = table;

export interface FunctionSignature {
	/** A trailing `?` marks an optional argument. */
	arguments: string[];
	over: boolean;
	condition: boolean;
	inputs_only: boolean;
	elementwise: boolean;
	run_level: boolean;
	in_constraint: boolean;
	description: string;
}

// Maps, not records: a framework may declare a measure named for an inherited property.
const SIGNATURES = new Map<string, FunctionSignature>(
	Object.entries(table.functions),
);

/** The one language function that only a solve gives. */
export const OBJECTIVE = "objective";

const ARITY_MESSAGES: Record<string, string> = {
	"0,0": "no_arguments",
	"1,1": "arguments",
	"2,3": "where_arguments",
};

export type FunctionGroup =
	| "collapsing"
	| "inputs_only"
	| "elementwise"
	| "conditional"
	| "run_level";

const GROUP_FLAGS = {
	collapsing: "over",
	inputs_only: "inputs_only",
	elementwise: "elementwise",
	conditional: "condition",
	run_level: "run_level",
} as const;

export function listLanguageFunctions(): string[] {
	return [...SIGNATURES.keys()];
}

export function listConstraintFunctions(): string[] {
	return [...SIGNATURES]
		.filter(([, signature]) => signature.in_constraint)
		.map(([name]) => name);
}

const ALIASES = new Map<string, string>(Object.entries(table.aliases));

/** An alias is a function's old name, kept so that saved expressions still read. */
export function resolveAlias(name: string): string {
	return ALIASES.get(name) ?? name;
}

export function signatureOf(name: string): FunctionSignature | undefined {
	return SIGNATURES.get(resolveAlias(name));
}

export function isInGroup(group: FunctionGroup, name: string): boolean {
	return SIGNATURES.get(name)?.[GROUP_FLAGS[group]] === true;
}

/** The `checks` message that refuses a call of `name` given `count` arguments, or
 * undefined when the count is one the signature takes. */
export function findArityMessage(
	name: string,
	count: number,
): string | undefined {
	const signature = SIGNATURES.get(name);
	if (signature === undefined) {
		return undefined;
	}
	const most = signature.arguments.length;
	const fewest = signature.arguments.filter((one) => !one.endsWith("?")).length;
	if (count >= fewest && count <= most) {
		return undefined;
	}
	const message = ARITY_MESSAGES[`${fewest},${most}`];
	if (message === undefined) {
		throw new Error(
			`No arity message for ${name} taking ${fewest} to ${most}.`,
		);
	}
	return message;
}
