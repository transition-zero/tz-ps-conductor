import type { ParserRuleContext, ParseTree } from "antlr4ng";
import { TerminalNode, Token } from "antlr4ng";
import { ExpressionParser, FactorContext } from "./generated/ExpressionParser";
import { endOf, tokenStream } from "./syntax";

/** A name written in an expression; `position` and `end` count code points. */
export interface NameAt {
	name: string;
	position: number;
	end: number;
}

export interface NamedReference {
	type: NameAt;
	step?: NameAt;
	attribute?: NameAt;
}

/**
 * Every reference of `text`, as far as the parser read it, so a text still being typed
 * names what it holds so far.
 */
export function namedReferences(text: string): NamedReference[] {
	const parser = new ExpressionParser(tokenStream(text));
	parser.removeErrorListeners();
	const found: NamedReference[] = [];
	collect(parser.constraint(), found);
	return found;
}

function collect(node: ParseTree, found: NamedReference[]) {
	if (node instanceof FactorContext && node.arguments() === null) {
		const head = node.head();
		const reference = node.reference();
		const type = head === null ? undefined : nameAt(head);
		if (type !== undefined && reference !== null) {
			const names = reference.name().map(nameAt);
			if (names.every((name) => name !== undefined)) {
				const [first, second] = names;
				found.push(
					second === undefined
						? { type, attribute: first }
						: { type, step: first, attribute: second },
				);
			}
			return;
		}
	}
	if (!(node instanceof TerminalNode)) {
		for (let index = 0; index < node.getChildCount(); index += 1) {
			const child = node.getChild(index);
			if (child !== null) {
				collect(child, found);
			}
		}
	}
}

// A token the parser conjured to recover from an error is in no stream.
function nameAt(node: ParserRuleContext): NameAt | undefined {
	const start = node.start;
	if (
		start === null ||
		start.tokenIndex < 0 ||
		start.type === Token.EOF ||
		node.stop === null
	) {
		return undefined;
	}
	return { name: node.getText(), position: start.start, end: endOf(node) };
}
