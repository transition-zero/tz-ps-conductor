import { Token } from "antlr4ng";
import { ExpressionParser } from "./generated/ExpressionParser";
import { utf16Offset } from "./position";
import { tokenStream } from "./syntax";

const CLOSER = new Map([
	[ExpressionParser.LPAR, ExpressionParser.RPAR],
	[ExpressionParser.LSQB, ExpressionParser.RSQB],
]);

/**
 * The offsets, in UTF-16 units, of the bracket beside the caret and its pair, or none.
 * A bracket inside a quoted value is part of the value, and one with no partner is not
 * paired.
 */
export function bracketPairAt(text: string, cursor: number): number[] {
	const open: { type: number; at: number }[] = [];
	const pairs = new Map<number, number>();
	for (const token of tokenStream(text).getTokens()) {
		if (token.channel !== Token.DEFAULT_CHANNEL) {
			continue;
		}
		const at = utf16Offset(text, token.start);
		if (CLOSER.has(token.type)) {
			open.push({ type: token.type, at });
		} else if (
			token.type === ExpressionParser.RPAR ||
			token.type === ExpressionParser.RSQB
		) {
			const last = open.at(-1);
			if (last !== undefined && CLOSER.get(last.type) === token.type) {
				open.pop();
				pairs.set(last.at, at);
				pairs.set(at, last.at);
			}
		}
	}
	for (const at of [cursor - 1, cursor]) {
		const partner = pairs.get(at);
		if (partner !== undefined) {
			return [at, partner].sort((a, b) => a - b);
		}
	}
	return [];
}
