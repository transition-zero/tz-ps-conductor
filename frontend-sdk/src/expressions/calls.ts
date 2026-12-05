import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import type { NameAt } from "./names";
import { tokenStream } from "./syntax";

/** Each function `text` calls, at each place it calls it; any text, read token by token. */
export function namedCalls(text: string): NameAt[] {
	const tokens = tokenStream(text)
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
	return tokens.flatMap((token, index) =>
		token.type === ExpressionParser.WORD &&
		tokens[index + 1]?.type === ExpressionParser.LPAR &&
		token.text != null
			? [{ name: token.text, position: token.start, end: token.stop + 1 }]
			: [],
	);
}

/** The name of each function `text` calls, once each, in the order first called. */
export function calledFunctions(text: string): string[] {
	return [...new Set(namedCalls(text).map(({ name }) => name))];
}
