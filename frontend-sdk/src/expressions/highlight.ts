import { type ParserRuleContext, type ParseTree, Token } from "antlr4ng";
import {
	ExpressionParser,
	FactorContext,
	NameContext,
	ValueContext,
} from "./generated/ExpressionParser";
import { tokenStream } from "./syntax";

export type SyntaxKind =
	| "type"
	| "function"
	| "attribute"
	| "value"
	| "keyword";

/** A run of `text` of one class; `kind` is absent for plain text. */
export interface Span {
	text: string;
	kind?: SyntaxKind;
}

const BY_TOKEN = new Map<number, SyntaxKind>([
	[ExpressionParser.NUMBER, "value"],
	[ExpressionParser.STRING, "value"],
	[ExpressionParser.OPEN_STRING, "value"],
	[ExpressionParser.OVER, "keyword"],
	[ExpressionParser.AND, "keyword"],
	[ExpressionParser.OR, "keyword"],
	[ExpressionParser.NOT, "keyword"],
	[ExpressionParser.IN, "keyword"],
	[ExpressionParser.LIKE, "keyword"],
]);

/**
 * The spans of `text`, which join back to exactly `text`, of a constraint or a derived
 * value alike: a derived value lacks only the sense, which the parser reports after it
 * has built the expression's tree. Text that does not parse yet is classed as far as the
 * parser read it.
 */
export function highlight(text: string): Span[] {
	const stream = tokenStream(text);
	const parser = new ExpressionParser(stream);
	parser.removeErrorListeners();
	const tree = parser.constraint();
	const byIndex = new Map<number, SyntaxKind>();
	classify(tree, byIndex);

	const points = [...text];
	const spans: Span[] = [];
	let at = 0;
	for (const token of stream.getTokens()) {
		if (token.type === Token.EOF) {
			break;
		}
		push(spans, points.slice(at, token.start).join(""), undefined);
		push(
			spans,
			points.slice(token.start, token.stop + 1).join(""),
			byIndex.get(token.tokenIndex) ?? BY_TOKEN.get(token.type),
		);
		at = token.stop + 1;
	}
	push(spans, points.slice(at).join(""), undefined);
	return spans;
}

function push(spans: Span[], text: string, kind: SyntaxKind | undefined) {
	if (text === "") {
		return;
	}
	const last = spans.at(-1);
	if (last !== undefined && last.kind === kind) {
		last.text += text;
	} else {
		spans.push({ text, kind });
	}
}

// A name, a value and a call's or reference's head take their class from the rule
// that holds them, whatever token they are written with.
function classify(node: ParseTree, kinds: Map<number, SyntaxKind>) {
	if (node instanceof FactorContext) {
		const head = node.head()?.start;
		if (head != null) {
			if (node.arguments() !== null) {
				kinds.set(head.tokenIndex, "function");
			} else if (node.reference() !== null) {
				kinds.set(head.tokenIndex, "type");
			}
		}
	} else if (node instanceof NameContext) {
		set(node, "attribute", kinds);
	} else if (node instanceof ValueContext) {
		set(node, "value", kinds);
	}
	for (let index = 0; index < node.getChildCount(); index += 1) {
		const child = node.getChild(index);
		if (child !== null) {
			classify(child, kinds);
		}
	}
}

function set(
	node: ParserRuleContext,
	kind: SyntaxKind,
	kinds: Map<number, SyntaxKind>,
) {
	if (node.start !== null && node.start.type !== Token.EOF) {
		kinds.set(node.start.tokenIndex, kind);
	}
}
