import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import { tokenStream } from "./syntax";

/** The name of each function `text` calls, once each, in the order first called. */
export function calledFunctions(text: string): string[] {
	const tokens = tokenStream(text)
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
	const names = tokens.flatMap((token, index) =>
		token.type === ExpressionParser.WORD &&
		tokens[index + 1]?.type === ExpressionParser.LPAR &&
		token.text != null
			? [token.text]
			: [],
	);
	return [...new Set(names)];
}
