import { CodeCompletionCore } from "antlr4-c3";
import type { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import messages from "./generated/messages.json";
import { tokenStream } from "./syntax";

/**
 * `from` and `typed` are in UTF-16 units, as a textarea counts. `keywords` are the
 * condition keywords the grammar takes at the cursor.
 */
export type Completion =
	| { kind: "type"; from: number; typed: string; keywords: string[] }
	| { kind: "keyword"; from: number; typed: string; keywords: string[] }
	| {
			kind: "attribute";
			type: string;
			/** The reference attribute stepped through, whose target's attributes these are. */
			step?: string;
			from: number;
			typed: string;
	  }
	| {
			kind: "key";
			type: string;
			/** The reference key stepped through, whose target's attributes these are. */
			step?: string;
			from: number;
			typed: string;
	  }
	| { kind: "over"; from: number; typed: string }
	| {
			kind: "value";
			type: string;
			key: string;
			from: number;
			typed: string;
			quote: string | undefined;
	  };

const NAMES = new Set([
	ExpressionParser.WORD,
	ExpressionParser.IN,
	ExpressionParser.NOT,
	ExpressionParser.LIKE,
	ExpressionParser.AND,
	ExpressionParser.OR,
]);
const KEYWORDS = new Map([
	[ExpressionParser.AND, "and"],
	[ExpressionParser.OR, "or"],
	[ExpressionParser.NOT, "not"],
]);
const VALUES = new Set([
	...NAMES,
	ExpressionParser.NUMBER,
	ExpressionParser.OPEN_STRING,
]);
const OPERATORS = new Set([
	ExpressionParser.ASSIGN,
	ExpressionParser.NE,
	ExpressionParser.LIKE,
	ExpressionParser.LT,
	ExpressionParser.LE,
	ExpressionParser.GT,
	ExpressionParser.GE,
]);

const { functions } = messages;

/** The functions the language itself defines; a measure is its framework's. */
export const LANGUAGE_FUNCTIONS = [
	...new Set([
		...functions.collapsing,
		...functions.inputs_only,
		...functions.conditional,
		...functions.run_level,
	]),
];

/** What accepting a function writes: its name and `(`, or `()` when it takes nothing. */
export function functionCall(name: string): string {
	return functions.run_level.includes(name) ? `${name}()` : `${name}(`;
}

export function completionAt(
	text: string,
	cursor: number,
): Completion | undefined {
	const before = text.slice(0, cursor);
	const stream = tokenStream(before);
	const tokens = stream.getTokens();
	const end = tokens.length - 1;
	const last = tokens[end - 1];
	const typing =
		last !== undefined &&
		VALUES.has(last.type) &&
		last.stop === [...before].length - 1
			? last
			: undefined;
	const caret = typing === undefined ? end : end - 1;

	const parser = new ExpressionParser(stream);
	parser.removeErrorListeners();
	const core = new CodeCompletionCore(parser);
	core.preferredRules = new Set([
		ExpressionParser.RULE_head,
		ExpressionParser.RULE_name,
		ExpressionParser.RULE_value,
	]);
	const { rules, tokens: candidates } = core.collectCandidates(caret);
	const keywords = [...KEYWORDS]
		.filter(([token]) => candidates.has(token))
		.map(([, word]) => word);

	const raw = typing?.text ?? "";
	const from = cursor - raw.length;
	if (rules.has(ExpressionParser.RULE_value)) {
		const type = selectedType(tokens, caret);
		const key = keyBefore(tokens, caret);
		if (type === undefined || key === undefined) {
			return undefined;
		}
		const quote =
			typing?.type === ExpressionParser.OPEN_STRING ? raw[0] : undefined;
		const typed = quote === undefined ? raw : raw.slice(1);
		return { kind: "value", type, key, from, typed, quote };
	}
	if (typing !== undefined && !NAMES.has(typing.type)) {
		return undefined;
	}
	if (rules.has(ExpressionParser.RULE_head)) {
		return { kind: "type", from, typed: raw, keywords };
	}
	const name = rules.get(ExpressionParser.RULE_name);
	if (name === undefined) {
		// A keyword is offered only once typing starts, since one fits after any value.
		return typing === undefined || keywords.length === 0
			? undefined
			: { kind: "keyword", from, typed: raw, keywords };
	}
	const afterDot = tokens[caret - 1]?.type === ExpressionParser.DOT;
	switch (name.ruleList.at(-1)) {
		case ExpressionParser.RULE_argument:
			return { kind: "over", from, typed: raw };
		case ExpressionParser.RULE_reference: {
			const owner = afterDot ? ownerBeforeDot(tokens, caret - 1) : undefined;
			return owner === undefined
				? undefined
				: { kind: "attribute", ...owner, from, typed: raw };
		}
		case ExpressionParser.RULE_filter: {
			const type = selectedType(tokens, caret);
			if (type === undefined) {
				return undefined;
			}
			const step = afterDot ? tokens[caret - 2]?.text : undefined;
			return step === undefined
				? { kind: "key", type, from, typed: raw }
				: { kind: "key", type, step, from, typed: raw };
		}
		default:
			return undefined;
	}
}

// The type whose attribute follows the `.` at `dot`: the name before it, or before the
// selection that ends there. A name with a `.` before it is a step through a reference,
// so the attribute is its target's; a step is never followed by another.
function ownerBeforeDot(
	tokens: Token[],
	dot: number,
): { type: string; step?: string } | undefined {
	const type = typeBeforeDot(tokens, dot);
	if (type !== undefined) {
		return { type };
	}
	const step = tokens[dot - 1];
	if (
		step === undefined ||
		!NAMES.has(step.type) ||
		tokens[dot - 2]?.type !== ExpressionParser.DOT
	) {
		return undefined;
	}
	const owner = typeBeforeDot(tokens, dot - 2);
	return owner === undefined || step.text == null
		? undefined
		: { type: owner, step: step.text };
}

function typeBeforeDot(tokens: Token[], dot: number): string | undefined {
	let index = dot - 1;
	if (tokens[index]?.type === ExpressionParser.RSQB) {
		index = openingBracket(tokens, index) - 1;
	}
	const type = tokens[index];
	if (
		type === undefined ||
		!NAMES.has(type.type) ||
		tokens[index - 1]?.type === ExpressionParser.DOT
	) {
		return undefined;
	}
	return type.text ?? undefined;
}

// The index of the `[` that the `]` at `close` closes, or -1.
function openingBracket(tokens: Token[], close: number): number {
	let depth = 0;
	for (let index = close; index >= 0; index -= 1) {
		const type = tokens[index]?.type;
		if (type === ExpressionParser.RSQB) {
			depth += 1;
		} else if (type === ExpressionParser.LSQB) {
			depth -= 1;
			if (depth === 0) {
				return index;
			}
		}
	}
	return -1;
}

// The type of the selection the caret is in: the name before its unclosed `[`.
function selectedType(tokens: Token[], caret: number): string | undefined {
	let depth = 0;
	for (let index = caret - 1; index > 0; index -= 1) {
		const type = tokens[index]?.type;
		if (type === ExpressionParser.RSQB) {
			depth += 1;
		} else if (type === ExpressionParser.LSQB) {
			if (depth === 0) {
				const named = tokens[index - 1];
				return named !== undefined && NAMES.has(named.type)
					? (named.text ?? undefined)
					: undefined;
			}
			depth -= 1;
		}
	}
	return undefined;
}

// The filter key before the operator, or the `in (` or `not in (`, that the caret's value
// follows. A key read one step through a reference has no values to offer.
function keyBefore(tokens: Token[], caret: number): string | undefined {
	for (let index = caret - 1; index > 0; index -= 1) {
		const type = tokens[index]?.type;
		const isList =
			type === ExpressionParser.IN &&
			tokens[index + 1]?.type === ExpressionParser.LPAR;
		if (type === undefined || !(OPERATORS.has(type) || isList)) {
			continue;
		}
		const keyAt =
			isList && tokens[index - 1]?.type === ExpressionParser.NOT
				? index - 2
				: index - 1;
		if (tokens[keyAt - 1]?.type === ExpressionParser.DOT) {
			return undefined;
		}
		return tokens[keyAt]?.text ?? undefined;
	}
	return undefined;
}

export function offersFor(
	completion: Completion,
	candidates: readonly string[],
): string[] {
	const typed = completion.typed.toLowerCase();
	const starting = candidates.filter((candidate) =>
		candidate.toLowerCase().startsWith(typed),
	);
	const containing = candidates.filter(
		(candidate) =>
			!candidate.toLowerCase().startsWith(typed) &&
			candidate.toLowerCase().includes(typed),
	);
	return [...starting, ...containing];
}

// How much of `rest`, the text after the cursor, belongs to the word or value the
// cursor is in: a quoted value runs through its closing quote.
function restOfToken(rest: string, completion: Completion): number {
	if (completion.kind !== "value" || completion.quote === undefined) {
		return /^\w*/.exec(rest)?.[0].length ?? 0;
	}
	for (let index = 0; index < rest.length; index += 1) {
		if (rest[index] === "\\") {
			index += 1;
		} else if (rest[index] === completion.quote) {
			return index + 1;
		}
	}
	return rest.length;
}

// The text with `offer` accepted at the cursor, and where the cursor goes after it.
// A value is always written quoted, so one holding a space still reads as one value,
// with its backslashes and its quote escaped.
export function accept(
	text: string,
	cursor: number,
	completion: Completion,
	offer: string,
): { text: string; cursor: number } {
	let inserted = offer;
	const end = cursor + restOfToken(text.slice(cursor), completion);
	if (completion.kind === "value") {
		const quote = completion.quote ?? '"';
		const escaped = offer
			.replaceAll("\\", "\\\\")
			.replaceAll(quote, `\\${quote}`);
		inserted = `${quote}${escaped}${quote}`;
	}
	return {
		text: text.slice(0, completion.from) + inserted + text.slice(end),
		cursor: completion.from + inserted.length,
	};
}
