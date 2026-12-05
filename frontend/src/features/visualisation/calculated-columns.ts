import type { TableColumn } from "@/features/visualisation/model";

export type CalculatedColumn = TableColumn & { inputs: string[] };

export const isCalculated = (column: TableColumn): column is CalculatedColumn =>
	column.inputs !== undefined;

/** Why a calculated column's text cannot be stored, and the column name at fault. */
export type CalculatedProblem =
	| { kind: "syntax" }
	| { kind: "no-column" }
	| { kind: "unknown" | "ambiguous" | "calculated"; name: string };

type Evaluate = (values: readonly (number | null)[]) => number | null;

const TOKEN =
	/\s*(?:(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|\[([^\]]*)\]|#(\d+)|([-+*/()]))/y;

interface Token {
	number?: number;
	/** A column named as the editor writes it, `[name]`. */
	name?: string;
	/** A column as stored, `#1` for the first input. */
	input?: number;
	operator?: string;
}

function tokens(text: string): Token[] | undefined {
	const found: Token[] = [];
	TOKEN.lastIndex = 0;
	while (TOKEN.lastIndex < text.length) {
		if (text.slice(TOKEN.lastIndex).trim() === "") break;
		const match = TOKEN.exec(text);
		if (!match) return undefined;
		const [, number, name, input, operator] = match;
		found.push(
			number !== undefined
				? { number: Number(number) }
				: name !== undefined
					? { name: name.trim() }
					: input !== undefined
						? { input: Number(input) }
						: { operator },
		);
	}
	return found;
}

const SYNTAX = new Error("syntax");

/** A recursive descent over `+ - * /`, brackets and unary minus; `refer` turns a column token into its input's index. */
function compile(list: Token[], refer: (token: Token) => number): Evaluate {
	let at = 0;
	const peek = () => list[at]?.operator;
	const binary =
		(apply: (a: number, b: number) => number | null) =>
		(left: Evaluate, right: Evaluate): Evaluate =>
		(values) => {
			const a = left(values);
			const b = right(values);
			return a === null || b === null ? null : apply(a, b);
		};
	const OPERATORS: Record<string, ReturnType<typeof binary>> = {
		"+": binary((a, b) => a + b),
		"-": binary((a, b) => a - b),
		"*": binary((a, b) => a * b),
		"/": binary((a, b) => (b === 0 ? null : a / b)),
	};
	const sequence = (next: () => Evaluate, operators: string) => () => {
		let left = next();
		for (let operator = peek(); operator && operators.includes(operator); ) {
			at += 1;
			left = (OPERATORS[operator] as ReturnType<typeof binary>)(left, next());
			operator = peek();
		}
		return left;
	};
	const primary = (): Evaluate => {
		const token = list[at];
		at += 1;
		if (token === undefined) throw SYNTAX;
		if (token.operator === "-") {
			const inner = primary();
			return (values) => {
				const value = inner(values);
				return value === null ? null : -value;
			};
		}
		if (token.operator === "(") {
			const inner = sum();
			if (list[at]?.operator !== ")") throw SYNTAX;
			at += 1;
			return inner;
		}
		if (token.number !== undefined) {
			const number = token.number;
			return () => number;
		}
		if (token.operator !== undefined) throw SYNTAX;
		const index = refer(token);
		return (values) => values[index] ?? null;
	};
	const product = sequence(primary, "*/");
	const sum = sequence(product, "+-");
	const evaluate = sum();
	if (at !== list.length) throw SYNTAX;
	return evaluate;
}

/**
 * A calculated column's value for one row, from its inputs' values in order: null when
 * an input is null, a division is by zero or the expression cannot be read.
 *
 * @example calculate("#1 / (#2 * 2)", [10, 5]) // 1
 */
export function calculate(
	expression: string,
	values: readonly (number | null)[],
): number | null {
	const list = tokens(expression);
	if (!list) return null;
	try {
		const value = compile(list, ({ input }) => {
			if (input === undefined || input < 1) throw SYNTAX;
			return input - 1;
		})(values);
		return value === null || Number.isFinite(value) ? value : null;
	} catch {
		return null;
	}
}

/**
 * The text a person writes, each column as `[name]`, as a calculated column stores it:
 * `#1` for its first input, whose id is `inputs[0]`. Only the formula columns of
 * `columns` can be read.
 */
export function parseCalculated(
	text: string,
	columns: readonly TableColumn[],
): { expression: string; inputs: string[] } | { problem: CalculatedProblem } {
	const list = tokens(text);
	if (!list || list.some(({ input }) => input !== undefined))
		return { problem: { kind: "syntax" } };
	const inputs: string[] = [];
	const written = new Map<Token, number>();
	const refer = (token: Token) => {
		const name = token.name ?? "";
		const named = columns.filter((column) => column.name === name);
		const [only] = named;
		if (only === undefined) throw { kind: "unknown", name };
		if (named.length > 1) throw { kind: "ambiguous", name };
		if (isCalculated(only)) throw { kind: "calculated", name };
		if (!inputs.includes(only.id)) inputs.push(only.id);
		const index = inputs.indexOf(only.id);
		written.set(token, index);
		return index;
	};
	try {
		compile(list, refer);
	} catch (error) {
		return {
			problem:
				error === SYNTAX ? { kind: "syntax" } : (error as CalculatedProblem),
		};
	}
	if (inputs.length === 0) return { problem: { kind: "no-column" } };
	const expression = list
		.map((token) =>
			written.has(token)
				? `#${(written.get(token) ?? 0) + 1}`
				: (token.operator ?? String(token.number)),
		)
		.join(" ");
	return { expression, inputs };
}

/** The calculated columns of `columns` that read the column `id`. */
export function usersOf(
	columns: readonly TableColumn[],
	id: string,
): CalculatedColumn[] {
	return columns.filter(
		(column): column is CalculatedColumn =>
			isCalculated(column) && column.inputs.includes(id),
	);
}
