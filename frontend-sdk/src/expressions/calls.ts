import { type ParseTree, TerminalNode, Token } from "antlr4ng";
import { ExpressionParser, FactorContext } from "./generated/ExpressionParser";
import type { NameAt } from "./names";
import { ROLLING, tokenStream } from "./syntax";

// The token index of each keyword the parser reads as a call's name, as in `like(…)`;
// in `x in (…)` or `[like in (…)]` it reads a filter's operator or key.
function keywordHeads(node: ParseTree, found: Set<number>) {
	if (node instanceof FactorContext && node.arguments() !== null) {
		const head = node.head()?.start;
		if (head != null && head.type !== ExpressionParser.WORD)
			found.add(head.tokenIndex);
	}
	if (node instanceof TerminalNode) return;
	for (let index = 0; index < node.getChildCount(); index += 1) {
		const child = node.getChild(index);
		if (child !== null) keywordHeads(child, found);
	}
}

// `rolling(24)` after `over=` is a window, whose size is no argument.
function isWindow(token: Token, before: Token | undefined) {
	return token.text === ROLLING && before?.type === ExpressionParser.ASSIGN;
}

/**
 * Each function `text` calls, at each place it calls it: a word before `(` in any text,
 * and a keyword where the parser reads it as a call's name.
 */
export function namedCalls(text: string): NameAt[] {
	const stream = tokenStream(text);
	const parser = new ExpressionParser(stream);
	parser.removeErrorListeners();
	const heads = new Set<number>();
	keywordHeads(parser.constraint(), heads);
	const tokens = stream
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
	return tokens.flatMap((token, index) =>
		tokens[index + 1]?.type === ExpressionParser.LPAR &&
		(token.type === ExpressionParser.WORD || heads.has(token.tokenIndex)) &&
		!isWindow(token, tokens[index - 1]) &&
		token.text != null
			? [{ name: token.text, position: token.start, end: token.stop + 1 }]
			: [],
	);
}

/** The name of each function `text` calls, once each, in the order first called. */
export function calledFunctions(text: string): string[] {
	return [...new Set(namedCalls(text).map(({ name }) => name))];
}
