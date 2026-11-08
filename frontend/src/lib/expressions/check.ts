import type { ParserRuleContext, Token } from "antlr4ng";
import { findArityMessage, isInGroup } from "./functions";
import {
	type ArgumentsContext,
	type ConditionContext,
	ConjunctionContext,
	type ExpressionContext,
	ExpressionParser,
	type FactorContext,
	type FilterContext,
	type HeadContext,
	type InversionContext,
	type NameContext,
	type ReferenceContext,
	type SelectionContext,
	TermContext,
} from "./generated/ExpressionParser";
import messages from "./generated/messages.json";
import {
	endOf,
	type SyntaxRefusal,
	syntaxRefusal,
	tokenStream,
} from "./syntax";

// A port of tz_ps_expressions' _checks.py; the shared check cases hold the two together.

export type AttributeKind = "input" | "variable" | "result";

export interface AttributeFacts {
	kind: AttributeKind;
	overTime: boolean;
	/** The one component type the attribute's value names, which a step follows. */
	references?: string;
}

export interface Shape {
	components: boolean;
	time: boolean;
}

export type FindAttribute = (
	componentType: string,
	attribute: string,
) => AttributeFacts | undefined;

/** Code points, as the API counts them; `end` is just past the text. */
interface Span {
	position: number;
	end: number;
}

export interface Filter extends Span {
	key: string;
	values: string[];
	operator: string;
	step?: string;
}

interface Name extends Span {
	name: string;
}

// An operation's `position` and `operator` mark its operator; its `end` is its text's.
type Node = Span &
	(
		| { kind: "number" }
		| { kind: "negation"; operand: Node }
		| {
				kind: "operation";
				operator: Name;
				left: Node;
				right: Node;
		  }
		| { kind: "call"; fn: string; args: Node[]; over?: Name }
		| {
				kind: "quantity";
				type: string;
				filters: Filter[];
				step?: Name;
				attribute: Name;
		  }
		| { kind: "selection"; type: string }
		| { kind: "condition" }
	);

interface Checked {
	shape: Shape;
	variable: string | undefined;
}

class CheckRefusal extends Error {
	constructor(readonly refusal: SyntaxRefusal) {
		super(refusal.message);
	}
}

const SCALAR: Checked = {
	shape: { components: false, time: false },
	variable: undefined,
};

/** A syntax refusal, the first check refusal, or the shape of the constraint's rows. */
export function checkConstraint(
	text: string,
	find: FindAttribute,
): { shape: Shape } | { refusal: SyntaxRefusal } {
	const syntax = syntaxRefusal(text);
	if (syntax !== undefined) {
		return { refusal: syntax };
	}
	const tree = new ExpressionParser(tokenStream(text)).constraint();
	const [left, right] = tree.expression();
	try {
		const shape = combine(
			check(buildExpression(left as ExpressionContext), find),
			check(buildExpression(right as ExpressionContext), find),
		).shape;
		return { shape };
	} catch (error) {
		if (error instanceof CheckRefusal) {
			return { refusal: error.refusal };
		}
		throw error;
	}
}

function check(node: Node, find: FindAttribute): Checked {
	switch (node.kind) {
		case "number":
			return SCALAR;
		case "negation":
			return check(node.operand, find);
		case "operation": {
			const left = check(node.left, find);
			const right = check(node.right, find);
			if (node.operator.name === "*" && left.variable && right.variable) {
				throw refuse("product", node.operator);
			}
			if (node.operator.name === "/" && right.variable) {
				throw refuse("divisor", node.operator, { name: right.variable });
			}
			return combine(left, right);
		}
		case "call":
			return checkCall(node, find);
		case "quantity":
			return checkQuantity(node, find);
		case "selection":
			throw refuse("selection", node, { type: node.type });
		case "condition":
			throw refuse("condition_in_constraint", node);
	}
}

function combine(left: Checked, right: Checked): Checked {
	return {
		shape: {
			components: left.shape.components || right.shape.components,
			time: left.shape.time || right.shape.time,
		},
		variable: left.variable ?? right.variable,
	};
}

function checkCall(
	node: Extract<Node, { kind: "call" }>,
	find: FindAttribute,
): Checked {
	const { fn, over } = node;
	if (isInGroup("results", fn)) {
		throw refuse("measure", node, { function: fn });
	}
	if (isInGroup("run_level", fn)) {
		if (over !== undefined) {
			throw refuse("over_function", over, { function: fn });
		}
		refuseArity(node, fn);
		return SCALAR;
	}
	if (fn === "where") {
		throw refuse("condition_in_constraint", node);
	}
	if (!isInGroup("collapsing", fn) && !isInGroup("inputs_only", fn)) {
		throw refuse("unknown_function", node, { function: fn });
	}
	refuseArity(node, fn);
	const [first] = node.args;
	if (first === undefined) {
		throw refuse("arguments", node, { function: fn });
	}
	if (over !== undefined) {
		if (!isInGroup("collapsing", fn)) {
			throw refuse("over_function", over, { function: fn });
		}
		if (over.name !== "components" && over.name !== "time") {
			throw refuse("over", over);
		}
	}
	const argument = check(first, find);
	if (isInGroup("inputs_only", fn) && argument.variable) {
		throw refuse("inputs_only", node, {
			function: fn,
			name: argument.variable,
		});
	}
	if (isInGroup("elementwise", fn)) {
		return argument;
	}
	const { shape } = argument;
	const kept =
		over?.name === "components"
			? { components: false, time: shape.time }
			: over?.name === "time"
				? { components: shape.components, time: false }
				: { components: false, time: false };
	return { shape: kept, variable: argument.variable };
}

function refuseArity(node: Extract<Node, { kind: "call" }>, fn: string): void {
	const key = findArityMessage(fn, node.args.length);
	if (key !== undefined) {
		throw refuse(key as keyof typeof messages.checks, node, { function: fn });
	}
}

function checkQuantity(
	node: Extract<Node, { kind: "quantity" }>,
	find: FindAttribute,
): Checked {
	for (const filter of node.filters) {
		if (filter.step !== undefined) {
			const target = stepTarget(find, node.type, filter.key, filter);
			const read = facts(find, target, filter.step, filter);
			if (read.kind !== "input") {
				throw refuse("filter_input", filter, {
					name: `${target}.${filter.step}`,
					kind: read.kind,
				});
			}
		}
	}
	const owner =
		node.step === undefined
			? node.type
			: stepTarget(find, node.type, node.step.name, node.step);
	const attribute = node.attribute.name;
	const found = facts(find, owner, attribute, node.attribute);
	if (found.kind === "result") {
		throw resultRefusal(find, owner, attribute, node.attribute);
	}
	return {
		shape: { components: !isOneName(node.filters), time: found.overTime },
		variable: found.kind === "variable" ? `${owner}.${attribute}` : undefined,
	};
}

// Only `Type["name"]` or `Type[name="x"]` names one component, so a shape never depends
// on the data.
function isOneName(filters: Filter[]): boolean {
	const [only] = filters;
	return (
		filters.length === 1 &&
		only !== undefined &&
		only.key === "name" &&
		only.operator === "=" &&
		only.values.length === 1 &&
		only.step === undefined
	);
}

function stepTarget(
	find: FindAttribute,
	type: string,
	attribute: string,
	where: Span,
): string {
	const target = facts(find, type, attribute, where).references;
	if (target === undefined) {
		throw refuse("step", where, { name: `${type}.${attribute}` });
	}
	return target;
}

function facts(
	find: FindAttribute,
	type: string,
	attribute: string,
	where: Span,
): AttributeFacts {
	const found = find(type, attribute);
	if (found === undefined) {
		throw refuse("unknown_attribute", where, {
			name: `${type}.${attribute}`,
		});
	}
	return found;
}

function resultRefusal(
	find: FindAttribute,
	type: string,
	attribute: string,
	where: Span,
): CheckRefusal {
	const name = `${type}.${attribute}`;
	if (attribute.endsWith("_opt")) {
		const stem = attribute.slice(0, -"_opt".length);
		if (find(type, stem)?.kind === "variable") {
			return refuse("result_of", where, {
				name,
				variable: `${type}.${stem}`,
			});
		}
	}
	return refuse("result", where, { name });
}

function refuse(
	key: keyof typeof messages.checks,
	{ position, end }: Span,
	values: Record<string, string> = {},
): CheckRefusal {
	const message = Object.entries(values).reduce(
		(text, [name, value]) => text.replaceAll(`{${name}}`, value),
		messages.checks[key],
	);
	return new CheckRefusal({ message, position, end });
}

// The tree, built as tz_ps_expressions' _parser.py builds it.

function buildExpression(node: ExpressionContext | TermContext): Node {
	const children = node.children;
	let built = buildOperand(children[0] as ParserRuleContext);
	for (let index = 1; index + 1 < children.length; index += 2) {
		const { symbol } = children[index] as unknown as { symbol: Token };
		const operand = children[index + 1] as ParserRuleContext;
		built = {
			kind: "operation",
			operator: {
				name: symbol.text ?? "",
				position: symbol.start,
				end: symbol.stop + 1,
			},
			left: built,
			right: buildOperand(operand),
			position: symbol.start,
			end: endOf(operand),
		};
	}
	return built;
}

function buildOperand(node: ParserRuleContext): Node {
	return node instanceof TermContext
		? buildExpression(node)
		: buildFactor(node as FactorContext);
}

function buildFactor(node: FactorContext): Node {
	const position = node.start?.start ?? 0;
	const end = endOf(node);
	const operand = node.factor();
	if (operand !== null) {
		return { kind: "negation", operand: buildFactor(operand), position, end };
	}
	if (node.NUMBER() !== null) {
		return { kind: "number", position, end };
	}
	const inner = node.condition();
	if (inner !== null) {
		return buildCondition(inner);
	}
	const name = node.head() as HeadContext;
	const args = node.arguments();
	return args !== null
		? buildCall(name, args, end)
		: buildReference(name, node.reference() as ReferenceContext, end);
}

// A constraint refuses every condition, so one is built only as far as where it starts.
function buildCondition(node: ConditionContext | ConjunctionContext): Node {
	const operands = node.children.filter(
		(child): child is ConjunctionContext | InversionContext =>
			"ruleIndex" in child,
	);
	const [only] = operands;
	if (operands.length > 1 || only === undefined) {
		return { kind: "condition", position: start(node), end: endOf(node) };
	}
	if (only instanceof ConjunctionContext) {
		return buildCondition(only);
	}
	const comparison = only.comparison();
	if (comparison === null || comparison.comparator() !== null) {
		return { kind: "condition", position: start(only), end: endOf(only) };
	}
	return buildExpression(comparison.expression()[0] as ExpressionContext);
}

function buildCall(
	name: HeadContext,
	node: ArgumentsContext,
	end: number,
): Node {
	const args: Node[] = [];
	let over: Name | undefined;
	for (const argument of node.argument()) {
		const inner = argument.condition();
		if (inner !== null) {
			args.push(buildCondition(inner));
		} else {
			const dimension = argument.name() as NameContext;
			over = nameOf(dimension);
		}
	}
	return {
		kind: "call",
		fn: name.getText(),
		args,
		over,
		position: start(name),
		end,
	};
}

export function buildReference(
	type: HeadContext,
	node: ReferenceContext,
	end: number,
): Extract<Node, { kind: "quantity" | "selection" }> {
	const selection = node.selection();
	const filters = selection === null ? [] : buildSelection(selection);
	const names = node.name();
	const position = start(type);
	const attribute = names.at(-1);
	if (attribute === undefined) {
		return { kind: "selection", type: type.getText(), position, end };
	}
	const step = names.length > 1 ? names[0] : undefined;
	return {
		kind: "quantity",
		type: type.getText(),
		filters,
		step: step === undefined ? undefined : nameOf(step),
		attribute: nameOf(attribute),
		position,
		end,
	};
}

export function buildSelection(node: SelectionContext): Filter[] {
	const names = node.names();
	if (names === null) {
		return node.filter().map(buildFilter);
	}
	const values = names.STRING().map((token) => token.getText().slice(1, -1));
	return [
		{
			key: "name",
			values,
			operator: values.length === 1 ? "=" : "in",
			position: start(names),
			end: endOf(names),
		},
	];
}

function buildFilter(node: FilterContext): Filter {
	const [key, step] = node.name();
	const list = node.values();
	const values =
		list !== null
			? list.value().map((value) => value.getText())
			: [(node.number() ?? node.value())?.getText() ?? ""];
	const operator =
		node.NOT() !== null
			? "not in"
			: (node.children
					.find(
						(child) =>
							!("ruleIndex" in child) &&
							(child as unknown as { symbol: Token }).symbol.type !==
								ExpressionParser.DOT,
					)
					?.getText() ?? "=");
	return {
		key: key?.getText() ?? "",
		values,
		operator,
		step: step?.getText(),
		position: key === undefined ? 0 : start(key),
		end: endOf(node),
	};
}

function start(node: ParserRuleContext): number {
	return node.start?.start ?? 0;
}

function nameOf(node: NameContext): Name {
	return { name: node.getText(), position: start(node), end: endOf(node) };
}
