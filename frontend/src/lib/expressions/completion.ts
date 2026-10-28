import { CodeCompletionCore } from "antlr4-c3";
import type { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import { tokenStream } from "./syntax";

/** `from` and `typed` are in UTF-16 units, as a textarea counts. */
export type Completion =
	| { kind: "type"; from: number; typed: string }
	| { kind: "attribute"; type: string; from: number; typed: string }
	| { kind: "key"; type: string; from: number; typed: string }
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
	ExpressionParser.SUM,
	ExpressionParser.IN,
]);
const VALUES = new Set([
	...NAMES,
	ExpressionParser.NUMBER,
	ExpressionParser.OPEN_STRING,
]);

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
		ExpressionParser.RULE_name,
		ExpressionParser.RULE_value,
	]);
	const { rules } = core.collectCandidates(caret);

	const raw = typing?.text ?? "";
	const from = cursor - raw.length;
	if (rules.has(ExpressionParser.RULE_value)) {
		const type = typeBefore(tokens, caret);
		const key = keyBefore(tokens, caret);
		if (type === undefined || key === undefined) {
			return undefined;
		}
		const quote =
			typing?.type === ExpressionParser.OPEN_STRING ? raw[0] : undefined;
		const typed = quote === undefined ? raw : raw.slice(1);
		return { kind: "value", type, key, from, typed, quote };
	}
	const name = rules.get(ExpressionParser.RULE_name);
	if (name === undefined || (typing !== undefined && !NAMES.has(typing.type))) {
		return undefined;
	}
	if (name.ruleList.at(-1) === ExpressionParser.RULE_reference) {
		if (tokens[caret - 1]?.type !== ExpressionParser.DOT) {
			return { kind: "type", from, typed: raw };
		}
		const type = typeBefore(tokens, caret);
		return type === undefined
			? undefined
			: { kind: "attribute", type, from, typed: raw };
	}
	const type = typeBefore(tokens, caret);
	return type === undefined
		? undefined
		: { kind: "key", type, from, typed: raw };
}

// The type of the `sum(` the caret is in.
function typeBefore(tokens: Token[], caret: number): string | undefined {
	for (let index = caret - 1; index >= 0; index -= 1) {
		if (
			tokens[index]?.type === ExpressionParser.SUM &&
			tokens[index + 1]?.type === ExpressionParser.LPAR
		) {
			const type = tokens[index + 2];
			return type !== undefined && index + 2 < caret && NAMES.has(type.type)
				? (type.text ?? undefined)
				: undefined;
		}
	}
	return undefined;
}

// The filter key before the `=` or the `in (` the caret's value follows.
function keyBefore(tokens: Token[], caret: number): string | undefined {
	for (let index = caret - 1; index > 0; index -= 1) {
		const type = tokens[index]?.type;
		if (
			type === ExpressionParser.ASSIGN ||
			(type === ExpressionParser.IN &&
				tokens[index + 1]?.type === ExpressionParser.LPAR)
		) {
			return tokens[index - 1]?.text ?? undefined;
		}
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
