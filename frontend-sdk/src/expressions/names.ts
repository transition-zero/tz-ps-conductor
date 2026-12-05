import type { ParserRuleContext, ParseTree } from "antlr4ng";
import { TerminalNode, Token } from "antlr4ng";
import {
	ExpressionParser,
	FactorContext,
	type SelectionContext,
} from "./generated/ExpressionParser";
import { endOf, tokenStream } from "./syntax";

/** A name written in an expression; `position` and `end` count code points. */
export interface NameAt {
	name: string;
	position: number;
	end: number;
}

/** A filter's key, and the attribute it steps to through the component the key names. */
export interface NamedFilter {
	key: NameAt;
	step?: NameAt;
}

export interface NamedReference {
	type: NameAt;
	step?: NameAt;
	attribute?: NameAt;
	filters: NamedFilter[];
}

/**
 * Every reference of `text`, as far as the parser read it, so a text still being typed
 * names what it holds so far.
 */
export function namedReferences(text: string): NamedReference[] {
	return named(text).references;
}

/** Each function `text` calls, at each place it calls it, as far as the parser read it. */
export function namedCalls(text: string): NameAt[] {
	return named(text).calls;
}

interface Named {
	references: NamedReference[];
	calls: NameAt[];
}

function named(text: string): Named {
	const parser = new ExpressionParser(tokenStream(text));
	parser.removeErrorListeners();
	const found: Named = { references: [], calls: [] };
	collect(parser.constraint(), found);
	return found;
}

function collect(node: ParseTree, found: Named) {
	if (node instanceof FactorContext) {
		const head = node.head();
		const reference = node.reference();
		const type = head === null ? undefined : nameAt(head);
		if (type !== undefined && node.arguments() !== null) {
			found.calls.push(type);
		} else if (type !== undefined && reference !== null) {
			const names = reference.name().map(nameAt);
			if (names.every((name) => name !== undefined)) {
				const [first, second] = names;
				const filters = filtersOf(reference.selection());
				found.references.push(
					second === undefined
						? { type, attribute: first, filters }
						: { type, step: first, attribute: second, filters },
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

// `Type["a", "b"]` names components, and holds no filter.
function filtersOf(selection: SelectionContext | null): NamedFilter[] {
	return (selection?.filter() ?? []).flatMap((filter) => {
		const [key, step] = filter.name().map(nameAt);
		if (key === undefined) return [];
		return step === undefined ? [{ key }] : [{ key, step }];
	});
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
