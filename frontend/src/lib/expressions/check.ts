import type { ParserRuleContext, Token } from "antlr4ng";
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
import { type SyntaxRefusal, syntaxRefusal, tokenStream } from "./syntax";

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

export interface Filter {
	key: string;
	values: string[];
	operator: string;
	step?: string;
	position: number;
}

type Node =
	| { kind: "number"; position: number }
	| { kind: "negation"; operand: Node; position: number }
	| {
			kind: "operation";
			operator: string;
			left: Node;
			right: Node;
			position: number;
	  }
	| {
			kind: "call";
			fn: string;
			args: Node[];
			over?: { name: string; position: number };
			position: number;
	  }
	| {
			kind: "quantity";
			type: string;
			filters: Filter[];
			step?: { name: string; position: number };
			attribute: { name: string; position: number };
			position: number;
	  }
	| { kind: "selection"; type: string; position: number }
	| { kind: "condition"; position: number };

interface Checked {
	shape: Shape;
	variable: string | undefined;
}

class CheckRefusal extends Error {
	constructor(readonly refusal: SyntaxRefusal) {
		super(refusal.message);
	}
}

const FUNCTIONS = messages.functions;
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
			if (node.operator === "*" && left.variable && right.variable) {
				throw refuse("product", node.position);
			}
			if (node.operator === "/" && right.variable) {
				throw refuse("divisor", node.position, { name: right.variable });
			}
			return combine(left, right);
		}
		case "call":
			return checkCall(node, find);
		case "quantity":
			return checkQuantity(node, find);
		case "selection":
			throw refuse("selection", node.position, { type: node.type });
		case "condition":
			throw refuse("condition_in_constraint", node.position);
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
	const { fn, position, over } = node;
	if (FUNCTIONS.results.includes(fn)) {
		throw refuse("measure", position, { function: fn });
	}
	if (FUNCTIONS.run_level.includes(fn)) {
		if (over !== undefined) {
			throw refuse("over_function", over.position, { function: fn });
		}
		if (node.args.length > 0) {
			throw refuse("no_arguments", position, { function: fn });
		}
		return SCALAR;
	}
	if (fn === "where") {
		throw refuse("condition_in_constraint", position);
	}
	if (
		!FUNCTIONS.collapsing.includes(fn) &&
		!FUNCTIONS.inputs_only.includes(fn)
	) {
		throw refuse("unknown_function", position, { function: fn });
	}
	const [first] = node.args;
	if (first === undefined || node.args.length !== 1) {
		throw refuse("arguments", position, { function: fn });
	}
	if (over !== undefined) {
		if (!FUNCTIONS.collapsing.includes(fn)) {
			throw refuse("over_function", over.position, { function: fn });
		}
		if (over.name !== "components" && over.name !== "time") {
			throw refuse("over", over.position);
		}
	}
	const argument = check(first, find);
	if (FUNCTIONS.inputs_only.includes(fn) && argument.variable) {
		throw refuse("inputs_only", position, {
			function: fn,
			name: argument.variable,
		});
	}
	if (FUNCTIONS.elementwise.includes(fn)) {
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

function checkQuantity(
	node: Extract<Node, { kind: "quantity" }>,
	find: FindAttribute,
): Checked {
	for (const filter of node.filters) {
		if (filter.step !== undefined) {
			const target = stepTarget(find, node.type, filter.key, filter.position);
			const read = facts(find, target, filter.step, filter.position);
			if (read.kind !== "input") {
				throw refuse("filter_input", filter.position, {
					name: `${target}.${filter.step}`,
					kind: read.kind,
				});
			}
		}
	}
	const owner =
		node.step === undefined
			? node.type
			: stepTarget(find, node.type, node.step.name, node.step.position);
	const { name: attribute, position } = node.attribute;
	const found = facts(find, owner, attribute, position);
	if (found.kind === "result") {
		throw resultRefusal(find, owner, attribute, position);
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
	position: number,
): string {
	const target = facts(find, type, attribute, position).references;
	if (target === undefined) {
		throw refuse("step", position, { name: `${type}.${attribute}` });
	}
	return target;
}

function facts(
	find: FindAttribute,
	type: string,
	attribute: string,
	position: number,
): AttributeFacts {
	const found = find(type, attribute);
	if (found === undefined) {
		throw refuse("unknown_attribute", position, {
			name: `${type}.${attribute}`,
		});
	}
	return found;
}

function resultRefusal(
	find: FindAttribute,
	type: string,
	attribute: string,
	position: number,
): CheckRefusal {
	const name = `${type}.${attribute}`;
	if (attribute.endsWith("_opt")) {
		const stem = attribute.slice(0, -"_opt".length);
		if (find(type, stem)?.kind === "variable") {
			return refuse("result_of", position, {
				name,
				variable: `${type}.${stem}`,
			});
		}
	}
	return refuse("result", position, { name });
}

function refuse(
	key: keyof typeof messages.checks,
	position: number,
	values: Record<string, string> = {},
): CheckRefusal {
	const message = Object.entries(values).reduce(
		(text, [name, value]) => text.replaceAll(`{${name}}`, value),
		messages.checks[key],
	);
	return new CheckRefusal({ message, position });
}

// The tree, built as tz_ps_expressions' _parser.py builds it.

function buildExpression(node: ExpressionContext | TermContext): Node {
	const children = node.children;
	let built = buildOperand(children[0] as ParserRuleContext);
	for (let index = 1; index + 1 < children.length; index += 2) {
		const operator = children[index] as unknown as { symbol: Token };
		built = {
			kind: "operation",
			operator: operator.symbol.text ?? "",
			left: built,
			right: buildOperand(children[index + 1] as ParserRuleContext),
			position: operator.symbol.start,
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
	const operand = node.factor();
	if (operand !== null) {
		return { kind: "negation", operand: buildFactor(operand), position };
	}
	if (node.NUMBER() !== null) {
		return { kind: "number", position };
	}
	const inner = node.condition();
	if (inner !== null) {
		return buildCondition(inner);
	}
	const name = node.head() as HeadContext;
	const args = node.arguments();
	return args !== null
		? buildCall(name, args)
		: buildReference(name, node.reference() as ReferenceContext);
}

// A constraint refuses every condition, so one is built only as far as where it starts.
function buildCondition(node: ConditionContext | ConjunctionContext): Node {
	const operands = node.children.filter(
		(child): child is ConjunctionContext | InversionContext =>
			"ruleIndex" in child,
	);
	const [only] = operands;
	if (operands.length > 1 || only === undefined) {
		return { kind: "condition", position: start(node) };
	}
	if (only instanceof ConjunctionContext) {
		return buildCondition(only);
	}
	const comparison = only.comparison();
	if (comparison === null || comparison.comparator() !== null) {
		return { kind: "condition", position: start(only) };
	}
	return buildExpression(comparison.expression()[0] as ExpressionContext);
}

function buildCall(name: HeadContext, node: ArgumentsContext): Node {
	const args: Node[] = [];
	let over: { name: string; position: number } | undefined;
	for (const argument of node.argument()) {
		const inner = argument.condition();
		if (inner !== null) {
			args.push(buildCondition(inner));
		} else {
			const dimension = argument.name() as NameContext;
			over = { name: dimension.getText(), position: start(dimension) };
		}
	}
	return {
		kind: "call",
		fn: name.getText(),
		args,
		over,
		position: start(name),
	};
}

export function buildReference(
	type: HeadContext,
	node: ReferenceContext,
): Extract<Node, { kind: "quantity" | "selection" }> {
	const selection = node.selection();
	const filters = selection === null ? [] : buildSelection(selection);
	const names = node.name();
	const position = start(type);
	const attribute = names.at(-1);
	if (attribute === undefined) {
		return { kind: "selection", type: type.getText(), position };
	}
	const step = names.length > 1 ? names[0] : undefined;
	return {
		kind: "quantity",
		type: type.getText(),
		filters,
		step:
			step === undefined
				? undefined
				: { name: step.getText(), position: start(step) },
		attribute: { name: attribute.getText(), position: start(attribute) },
		position,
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
	};
}

function start(node: ParserRuleContext): number {
	return node.start?.start ?? 0;
}
