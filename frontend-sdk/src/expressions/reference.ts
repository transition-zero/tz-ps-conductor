import type { ParserRuleContext, ParseTree } from "antlr4ng";
import { TerminalNode } from "antlr4ng";
import {
	type AttributeKind,
	buildReference,
	buildSelection,
	type Filter,
} from "./check";
import {
	ArgumentsContext,
	ExpressionParser,
	FactorContext,
	type HeadContext,
	type ReferenceContext,
} from "./generated/ExpressionParser";
import { utf16Offset } from "./position";
import {
	type ExpressionMode,
	endOf,
	syntaxRefusal,
	tokenStream,
} from "./syntax";

/**
 * A reference in an expression, spanning `start` to `end` in UTF-16 units. `text` is what
 * a preview of it reads: the reference, or the measure's call when it is a measure's
 * selection.
 */
export interface ReferenceAt {
	start: number;
	end: number;
	text: string;
	type: string;
	filters: Filter[];
	step?: string;
	attribute?: string;
	measure?: string;
}

export interface AttributeWords {
	label: string;
	unit?: string | null;
	kind: AttributeKind;
	overTime: boolean;
	/** The one component type the attribute's value names. */
	references?: string;
	/** As `AttributeFacts` holds it. */
	pairedInput?: string;
}

export type DescribeAttribute = (
	componentType: string,
	attribute: string,
) => AttributeWords | undefined;

export interface MeasureWords {
	unit: string;
	overTime: boolean;
}

export type DescribeMeasure = (measure: string) => MeasureWords | undefined;

/**
 * The reference the cursor is in, else the last before it, else the first; none while
 * the text does not parse.
 */
export function referenceAt(
	text: string,
	cursor: number,
	mode: ExpressionMode,
): ReferenceAt | undefined {
	if (syntaxRefusal(text, mode) !== undefined) {
		return undefined;
	}
	const parser = new ExpressionParser(tokenStream(text));
	parser.removeErrorListeners();
	const tree =
		mode === "constraint" ? parser.constraint() : parser.expression();
	const found = [...referencesIn(tree)].map((factor) => spanned(text, factor));
	const at = [...text.slice(0, cursor)].length;
	const before = found.filter(({ from }) => from <= at);
	return (before.at(-1) ?? found[0])?.reference;
}

function* referencesIn(node: ParseTree): Generator<FactorContext> {
	if (
		node instanceof FactorContext &&
		node.head() !== null &&
		node.reference() !== null
	) {
		yield node;
		return;
	}
	if (!(node instanceof TerminalNode)) {
		for (let index = 0; index < node.getChildCount(); index += 1) {
			const child = node.getChild(index);
			if (child !== null) {
				yield* referencesIn(child);
			}
		}
	}
}

function spanned(
	text: string,
	factor: FactorContext,
): { from: number; to: number; reference: ReferenceAt } {
	const built = buildReference(
		factor.head() as HeadContext,
		factor.reference() as ReferenceContext,
		endOf(factor),
	);
	const call = built.kind === "selection" ? callAround(factor) : undefined;
	const shown = call ?? factor;
	const from = shown.start?.start ?? 0;
	const to = (shown.stop?.stop ?? from - 1) + 1;
	const start = utf16Offset(text, from);
	const end = utf16Offset(text, to);
	return {
		from,
		to: (factor.stop?.stop ?? -1) + 1,
		reference: {
			start,
			end,
			text: text.slice(start, end),
			type: built.type,
			filters:
				built.kind === "quantity" ? built.filters : selectionFilters(factor),
			...(built.kind === "quantity" && built.step !== undefined
				? { step: built.step.name }
				: {}),
			...(built.kind === "quantity" ? { attribute: built.attribute.name } : {}),
			...(call === undefined ? {} : { measure: call.head()?.getText() }),
		},
	};
}

function selectionFilters(factor: FactorContext): Filter[] {
	const selection = factor.reference()?.selection() ?? null;
	return selection === null ? [] : buildSelection(selection);
}

// The call whose one argument is exactly this selection.
function callAround(factor: FactorContext): FactorContext | undefined {
	let node: ParserRuleContext = factor;
	while (node.parent !== null && !(node.parent instanceof ArgumentsContext)) {
		if (node.parent.getChildCount() !== 1) {
			return undefined;
		}
		node = node.parent;
	}
	const call = node.parent?.parent;
	return call instanceof FactorContext ? call : undefined;
}

const KINDS: Record<AttributeKind, string> = {
	input: "An input.",
	variable: "A variable.",
	result: "A result.",
};

const PHRASES: Record<string, string> = {
	"=": "is",
	"!=": "is not",
	in: "is",
	"not in": "is not",
	like: "matches",
	"<": "is below",
	"<=": "is at most",
	">": "is above",
	">=": "is at least",
};

/** The reference in words, with what `wordsFor` says of its attribute and `measureFor` of its measure. */
export function readReference(
	reference: ReferenceAt,
	wordsFor: DescribeAttribute,
	measureFor: DescribeMeasure = () => undefined,
): string {
	const subject = subjectOf(reference.type, reference.filters);
	if (reference.attribute === undefined) {
		if (reference.measure === undefined) {
			return sentence(subject);
		}
		const words = measureFor(reference.measure);
		const unit = words === undefined ? "" : ` (${words.unit})`;
		const time = words?.overTime ? ", at each timestep" : "";
		return sentence(`${reference.measure}${unit} of ${subject}${time}`);
	}
	const target =
		reference.step === undefined
			? undefined
			: wordsFor(reference.type, reference.step)?.references;
	const owner = reference.step === undefined ? reference.type : target;
	const words =
		owner === undefined ? undefined : wordsFor(owner, reference.attribute);
	const label = words?.label ?? reference.attribute;
	const unit = words?.unit ? ` (${words.unit})` : "";
	const through =
		reference.step === undefined
			? ""
			: ` the ${reference.step}${target === undefined ? "" : ` (${target})`} of`;
	const time = words?.overTime ? ", at each timestep" : "";
	const kind = words === undefined ? "" : ` ${KINDS[words.kind]}`;
	return `${sentence(`${label}${unit} of${through} ${subject}${time}`)}${kind}`;
}

function subjectOf(type: string, filters: Filter[]): string {
	const [only] = filters;
	if (only === undefined) {
		return `every ${type}`;
	}
	if (filters.length === 1 && only.key === "name" && only.step === undefined) {
		if (only.operator === "=") {
			return `${type} ${quoted(only.values[0] ?? "")}`;
		}
		if (only.operator === "in") {
			return `each ${type} named ${listed(only.values)}`;
		}
	}
	return `each ${type} whose ${filters.map(clause).join(" and ")}`;
}

function clause(filter: Filter): string {
	const key =
		filter.step === undefined ? filter.key : `${filter.key}'s ${filter.step}`;
	const numeric = ["<", "<=", ">", ">="].includes(filter.operator);
	const values = numeric ? (filter.values[0] ?? "") : listed(filter.values);
	return `${key} ${PHRASES[filter.operator] ?? filter.operator} ${values}`;
}

function listed(values: string[]): string {
	const shown = values.map(quoted);
	return shown.length < 2
		? shown.join("")
		: `${shown.slice(0, -1).join(", ")} or ${shown.at(-1)}`;
}

function quoted(value: string): string {
	return /^["']/.test(value) ? `"${value.slice(1, -1)}"` : `"${value}"`;
}

function sentence(text: string): string {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
