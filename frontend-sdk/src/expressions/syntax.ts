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
	WindowContext,
} from "./generated/ExpressionParser";
import messages from "./generated/messages.json";

/** A constraint compares two sides; a derived value is one expression. */
export type ExpressionMode = "constraint" | "derived";

/**
 * `position` and `end` count code points, as the API does. `end` is just past what starts
 * at `position`; `utf16Range` gives both in the textarea's units.
 */
export interface SyntaxRefusal {
	message: string;
	position: number;
	end: number;
}

interface ExpectedEntry {
	mode?: ExpressionMode;
	includes?: string[];
	tokens?: string[];
	after?: string;
	text: string;
}

const END_TOKEN = "EOF";
export const ROLLING = "rolling";
export const PERIODS = ["day", "month"];
// The digits a rolling window's size may hold, leading zeros apart, as the Python parser
// holds it.
const MOST_SIZE_DIGITS = 9;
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
			return tokenRefusal(
				refusal("unreadable", { text: token.text ?? "" }),
				token,
			);
		}
		if (token.type === ExpressionLexer.OPEN_STRING) {
			return tokenRefusal(
				refusal("open_string", { quote: token.text?.[0] ?? "" }),
				token,
			);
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
// single-`=` comparison, a number too large to hold, a second `over=` in one call, and a
// window's size after a name that takes none, that is not a whole number, that is too
// large or that is zero.
function* refusalsIn(node: ParseTree): Generator<SyntaxRefusal> {
	if (node instanceof SenseContext) {
		const key =
			node.start === null ? undefined : SENSE_REFUSALS.get(node.start.type);
		if (key !== undefined && node.start !== null) {
			yield tokenRefusal(refusal(key), node.start);
		}
	} else if (
		node instanceof ComparatorContext &&
		node.start?.type === ExpressionParser.ASSIGN
	) {
		yield tokenRefusal(refusal("single_equals"), node.start);
	} else if (node instanceof FactorContext) {
		const number = node.NUMBER();
		if (number !== null && !Number.isFinite(Number(number.getText()))) {
			yield tokenRefusal(refusal("number_too_large"), number.symbol);
		}
	} else if (node instanceof WindowContext) {
		const size = node.NUMBER();
		const open = node.LPAR();
		if (size !== null && open !== null && node.name().getText() !== ROLLING) {
			yield {
				message: refusal("window_size"),
				position: open.symbol.start,
				end: endOf(node),
			};
		} else if (size !== null && !/^[0-9]+$/.test(size.getText())) {
			yield tokenRefusal(refusal("window_size_whole"), size.symbol);
		} else if (
			size !== null &&
			size.getText().replace(/^0+/, "").length > MOST_SIZE_DIGITS
		) {
			yield tokenRefusal(refusal("number_too_large"), size.symbol);
		} else if (size !== null && /^0+$/.test(size.getText())) {
			yield tokenRefusal(refusal("window_size_zero"), size.symbol);
		}
	} else if (node instanceof ArgumentsContext) {
		const [, second] = node
			.argument()
			.filter((argument) => argument.OVER() !== null);
		if (second !== undefined) {
			yield {
				message: refusal("repeated_over"),
				position: second.start?.start ?? 0,
				end: endOf(second),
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
		end: found.stop + 1,
	};
}

function tokenRefusal(message: string, token: Token): SyntaxRefusal {
	return { message, position: token.start, end: token.stop + 1 };
}

/** Where the text of a parse node ends, in code points, past its last token. */
export function endOf(node: ParserRuleContext): number {
	return (node.stop?.stop ?? -1) + 1;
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
