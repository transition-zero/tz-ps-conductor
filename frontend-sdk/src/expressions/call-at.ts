import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import { ROLLING, tokenStream } from "./syntax";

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

function defaultTokens(text: string): Token[] {
	return tokenStream(text)
		.getTokens()
		.filter(({ channel }) => channel === Token.DEFAULT_CHANNEL);
}

/**
 * The size of the rolling window whose brackets hold the caret, which is in UTF-16
 * units; undefined outside one, and for a size that is not a whole number of at least 1.
 */
export function rollingSizeAt(
	text: string,
	cursor: number,
): number | undefined {
	const types = defaultTokens(text.slice(0, cursor)).map(({ type }) => type);
	const open = types.lastIndexOf(ExpressionParser.LPAR);
	if (open < 2 || types.includes(ExpressionParser.RPAR, open)) {
		return undefined;
	}
	// The tokens up to the bracket are whole, so they sit at the same places in the text.
	const tokens = defaultTokens(text);
	const [assign, name, , size] = tokens.slice(open - 2, open + 2);
	if (assign?.type !== ExpressionParser.ASSIGN || name?.text !== ROLLING) {
		return undefined;
	}
	const written = size?.type === ExpressionParser.NUMBER ? size.text : null;
	return written != null && /^\d+$/.test(written) && Number(written) >= 1
		? Number(written)
		: undefined;
}
