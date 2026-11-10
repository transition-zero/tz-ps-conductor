import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import { tokenStream } from "./syntax";

export interface CallAt {
	name: string;
	/** The index of the argument the caret is in, counting commas outside a selection. */
	argument: number;
}

/** The innermost call whose parentheses hold the caret, which is in UTF-16 units. */
export function callAt(text: string, cursor: number): CallAt | undefined {
	const tokens = tokenStream(text.slice(0, cursor))
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
	let argument = 0;
	let calls = 0;
	let selections = 0;
	for (let index = tokens.length - 1; index >= 0; index -= 1) {
		const type = tokens[index]?.type;
		if (type === ExpressionParser.RPAR) {
			calls += 1;
		} else if (type === ExpressionParser.RSQB) {
			selections += 1;
		} else if (type === ExpressionParser.LSQB) {
			if (selections > 0) {
				selections -= 1;
			} else {
				argument = 0;
			}
		} else if (type === ExpressionParser.COMMA && calls === 0) {
			if (selections === 0) {
				argument += 1;
			}
		} else if (type === ExpressionParser.LPAR) {
			if (calls > 0) {
				calls -= 1;
				continue;
			}
			const name = tokens[index - 1];
			if (name?.type === ExpressionParser.WORD && name.text != null) {
				return { name: name.text, argument };
			}
			argument = 0;
		}
	}
	return undefined;
}
