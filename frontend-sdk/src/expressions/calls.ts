import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import type { NameAt } from "./names";
import { tokenStream } from "./syntax";

// Keywords the grammar also takes as a call's name.
const KEYWORD_HEADS = new Set([
	ExpressionParser.IN,
	ExpressionParser.LIKE,
	ExpressionParser.AND,
	ExpressionParser.OR,
]);

// What ends an operand, after which a keyword is an operator: `x in (…)`, `1 and (…)`.
// `not in (…)` is the filter's operator too.
const OPERAND_ENDS = new Set([
	ExpressionParser.WORD,
	ExpressionParser.NUMBER,
	ExpressionParser.STRING,
	ExpressionParser.RPAR,
	ExpressionParser.RSQB,
	ExpressionParser.NOT,
]);

const isHead = (token: Token, before: Token | undefined) =>
	token.type === ExpressionParser.WORD ||
	(KEYWORD_HEADS.has(token.type) &&
		(before === undefined || !OPERAND_ENDS.has(before.type)));

/** Each function `text` calls, at each place it calls it; any text, read token by token. */
export function namedCalls(text: string): NameAt[] {
	const tokens = tokenStream(text)
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
	return tokens.flatMap((token, index) =>
		tokens[index + 1]?.type === ExpressionParser.LPAR &&
		isHead(token, tokens[index - 1]) &&
		token.text != null
			? [{ name: token.text, position: token.start, end: token.stop + 1 }]
			: [],
	);
}

/** The name of each function `text` calls, once each, in the order first called. */
export function calledFunctions(text: string): string[] {
	return [...new Set(namedCalls(text).map(({ name }) => name))];
}
