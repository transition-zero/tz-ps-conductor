import {
	type ATNSimulator,
	BaseErrorListener,
	CharStream,
	CommonTokenStream,
	type ParserRuleContext,
	type ParseTree,
	type Recognizer,
	TerminalNode,
	Token,
} from "antlr4ng";
import { ExpressionLexer } from "./generated/ExpressionLexer";
import {
	ArgumentsContext,
	ComparatorContext,
	ExpressionParser,
	FactorContext,
	SenseContext,
} from "./generated/ExpressionParser";
import messages from "./generated/messages.json";

/** A constraint compares two sides; a derived value is one expression. */
export type ExpressionMode = "constraint" | "derived";

/** `position` counts code points, as the API does. */
export interface SyntaxRefusal {
	message: string;
	position: number;
}

interface ExpectedEntry {
	mode?: ExpressionMode;
	includes?: string[];
	tokens?: string[];
	after?: string;
	text: string;
}

const END_TOKEN = "EOF";
const AFTER_A_VALUE = new Set([END_TOKEN, "PLUS", "MINUS", "STAR", "SLASH"]);

const SENSE_REFUSALS = new Map([
	[ExpressionParser.GT, "strict_greater"],
	[ExpressionParser.LT, "strict_less"],
	[ExpressionParser.ASSIGN, "single_equals"],
]);

/** Every token of `text`, the last one EOF. */
export function tokenStream(text: string): CommonTokenStream {
	const lexer = new ExpressionLexer(CharStream.fromString(text));
	lexer.removeErrorListeners();
	const stream = new CommonTokenStream(lexer);
	stream.fill();
	return stream;
}

class StopParse extends Error {}

interface FirstError {
	token: Token;
	expected: Set<string>;
	tree: ParserRuleContext;
}

// Stops at the first error, as the Python parser does. Recovery would go on to build a
// sense from the token at fault, so `sum(A.x >` would be refused as a strict sense.
class FirstErrorListener extends BaseErrorListener {
	error: FirstError | undefined;

	override syntaxError<S extends Token, T extends ATNSimulator>(
		recognizer: Recognizer<T>,
		offendingSymbol: S | null,
	): void {
		const parser = recognizer as unknown as ExpressionParser;
		const expected = new Set(
			parser.getExpectedTokens().toArray().map(tokenName),
		);
		let root = parser.context as ParserRuleContext;
		while (root.parent !== null) {
			root = root.parent;
		}
		this.error = { token: offendingSymbol as Token, expected, tree: root };
		throw new StopParse();
	}
}

export function syntaxRefusal(
	text: string,
	mode: ExpressionMode = "constraint",
): SyntaxRefusal | undefined {
	const stream = tokenStream(text);
	const unreadable = lexicalRefusal(stream.getTokens());
	if (unreadable !== undefined) {
		return unreadable;
	}
	const parser = new ExpressionParser(stream);
	parser.removeErrorListeners();
	const listener = new FirstErrorListener();
	parser.addErrorListener(listener);
	try {
		if (mode === "constraint") {
			return first([...refusalsIn(parser.constraint())]);
		}
		const tree = parser.expression();
		const inside = first([...refusalsIn(tree)]);
		const following = stream.LT(1);
		if (
			inside !== undefined ||
			following === null ||
			following.type === Token.EOF
		) {
			return inside;
		}
		return syntaxError(
			stream,
			{
				token: following,
				expected: AFTER_A_VALUE,
				tree,
			},
			mode,
		);
	} catch (error) {
		if (!(error instanceof StopParse) || listener.error === undefined) {
			throw error;
		}
		return first([
			...refusalsIn(listener.error.tree),
			syntaxError(stream, listener.error, mode),
		]);
	}
}

function lexicalRefusal(tokens: Token[]): SyntaxRefusal | undefined {
	for (const token of tokens) {
		if (token.type === ExpressionLexer.UNREADABLE) {
			return {
				message: refusal("unreadable", { text: token.text ?? "" }),
				position: token.start,
			};
		}
		if (token.type === ExpressionLexer.OPEN_STRING) {
			return {
				message: refusal("open_string", { quote: token.text?.[0] ?? "" }),
				position: token.start,
			};
		}
	}
	return undefined;
}

// The earliest in the text; on a tie, the one listed first.
function first(refusals: SyntaxRefusal[]): SyntaxRefusal | undefined {
	return refusals.reduce<SyntaxRefusal | undefined>(
		(earliest, one) =>
			earliest === undefined || one.position < earliest.position
				? one
				: earliest,
		undefined,
	);
}

// What the grammar takes but an expression refuses: a strict or single-`=` sense, a
// single-`=` comparison, a number too large to hold, and a second `over=` in one call.
function* refusalsIn(node: ParseTree): Generator<SyntaxRefusal> {
	if (node instanceof SenseContext) {
		const key =
			node.start === null ? undefined : SENSE_REFUSALS.get(node.start.type);
		if (key !== undefined && node.start !== null) {
			yield { message: refusal(key), position: node.start.start };
		}
	} else if (
		node instanceof ComparatorContext &&
		node.start?.type === ExpressionParser.ASSIGN
	) {
		yield { message: refusal("single_equals"), position: node.start.start };
	} else if (node instanceof FactorContext) {
		const number = node.NUMBER();
		if (number !== null && !Number.isFinite(Number(number.getText()))) {
			yield {
				message: refusal("number_too_large"),
				position: number.symbol.start,
			};
		}
	} else if (node instanceof ArgumentsContext) {
		const [, second] = node
			.argument()
			.map((argument) => argument.OVER())
			.filter((over) => over !== null);
		if (second !== undefined) {
			yield {
				message: refusal("repeated_over"),
				position: second.symbol.start,
			};
		}
	}
	if (!(node instanceof TerminalNode)) {
		for (let index = 0; index < node.getChildCount(); index += 1) {
			const child = node.getChild(index);
			if (child !== null) {
				yield* refusalsIn(child);
			}
		}
	}
}

function syntaxError(
	stream: CommonTokenStream,
	error: FirstError,
	mode: ExpressionMode,
): SyntaxRefusal {
	const found = error.token;
	const previous =
		found.tokenIndex > 0 ? stream.get(found.tokenIndex - 1).type : undefined;
	return {
		message: syntaxMessage(
			error.expected,
			previous === undefined ? undefined : tokenName(previous),
			found.type === Token.EOF ? undefined : (found.text ?? ""),
			mode,
		),
		position: found.start,
	};
}

function tokenName(type: number): string {
	return type === Token.EOF
		? END_TOKEN
		: (ExpressionParser.symbolicNames[type] ?? String(type));
}

// The first entry whose every condition holds names what was expected.
function syntaxMessage(
	expected: Set<string>,
	previous: string | undefined,
	found: string | undefined,
	mode: ExpressionMode,
): string {
	const { syntax } = messages;
	const entry = (syntax.expected as ExpectedEntry[]).find(
		(one) =>
			(one.mode === undefined || one.mode === mode) &&
			(one.includes === undefined ||
				one.includes.every((name) => expected.has(name))) &&
			(one.tokens === undefined ||
				(one.tokens.length === expected.size &&
					one.tokens.every((name) => expected.has(name)))) &&
			(one.after === undefined || one.after === previous),
	);
	const foundText =
		found === undefined ? syntax.end : fill(syntax.found, { text: found });
	return fill(syntax.message, {
		expected: entry?.text ?? "",
		found: foundText,
	});
}

function refusal(key: string, values: Record<string, string> = {}): string {
	const refusals: Record<string, string> = messages.refusals;
	return fill(refusals[key] ?? key, values);
}

function fill(template: string, values: Record<string, string>): string {
	return Object.entries(values).reduce(
		(text, [key, value]) => text.replaceAll(`{${key}}`, value),
		template,
	);
}
