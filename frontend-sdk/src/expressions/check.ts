import type { ParserRuleContext, Token } from "antlr4ng";
import {
	findArityMessage,
	isInGroup,
	OBJECTIVE,
	resolveAlias,
	signatureOf,
} from "./functions";
import {
	type ArgumentsContext,
	type ComparisonContext,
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
	type WindowContext,
} from "./generated/ExpressionParser";
import messages from "./generated/messages.json";
import {
	endOf,
	PERIODS,
	ROLLING,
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
	/** The input a result belongs beside, which may be the variable it solves. */
	pairedInput?: string;
}

export interface Shape {
	components: boolean;
	time: boolean;
	/** What one row over time covers, as `over=` takes it, where that is not one timestep. */
	window?: string;
}

export type FindAttribute = (
	componentType: string,
	attribute: string,
) => AttributeFacts | undefined;

export interface MeasureFacts {
	overTime: boolean;
	/** A built-in's formula is not served, so whether its value over time counts the
	 * hours of each timestep is left to the server. */
	isBuiltIn?: boolean;
	/** The types the measure has rows of; undefined for every type. */
	componentTypes?: string[];
}

/** The facts of the measure or built-in `name` on the framework, undefined when it has none. */
export type FindMeasure = (name: string) => MeasureFacts | undefined;

interface Rules {
	find: FindAttribute;
	findMeasure: FindMeasure;
	/** The framework's name as the server writes it in a refusal. */
	framework: string;
	derived: boolean;
}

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
		// `over` spans what `over=` names, and `window` holds it where it is a window.
		| { kind: "call"; fn: string; args: Node[]; over?: Name; window?: string }
		| {
				kind: "quantity";
				type: string;
				filters: Filter[];
				step?: Name;
				attribute: Name;
		  }
		| { kind: "selection"; type: string; filters: Filter[] }
		| {
				kind: "comparison" | "logical";
				operator: Name;
				left: Node;
				right: Node;
		  }
		| { kind: "not"; operand: Node }
	);

interface Checked {
	shape: Shape;
	variable: string | undefined;
	isCondition?: boolean;
	// How many times a value over time counts the hours of each timestep: 1 for an
	// energy, 0 for a power; undefined where it has no time dimension, and UNKNOWN_HOURS
	// where only the server can tell.
	hours?: number;
}

const UNKNOWN_HOURS = Number.NaN;

const isKnown = (hours: number | undefined): hours is number =>
	hours !== undefined && !Number.isNaN(hours);

const WEIGHTED = new Set(["sum", "mean", "count"]);

function calculateHours(
	operator: string,
	left: number | undefined,
	right: number | undefined,
): number | undefined {
	if (left === undefined && right === undefined) {
		return undefined;
	}
	if (operator === "*") {
		return (left ?? 0) + (right ?? 0);
	}
	if (operator === "/") {
		return (left ?? 0) - (right ?? 0);
	}
	return left ?? right;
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
	findMeasure: FindMeasure,
	framework: string,
): { shape: Shape } | { refusal: SyntaxRefusal } {
	const syntax = syntaxRefusal(text);
	if (syntax !== undefined) {
		return { refusal: syntax };
	}
	const tree = new ExpressionParser(tokenStream(text)).constraint();
	const [left, right] = tree.expression();
	const sense = tree.sense();
	const rules = { find, findMeasure, framework, derived: false };
	return settle(
		() =>
			combine(
				checkValue(buildExpression(left as ExpressionContext), rules),
				checkValue(buildExpression(right as ExpressionContext), rules),
				{ position: start(sense), end: endOf(sense) },
			).shape,
	);
}

/**
 * A syntax refusal, the first check refusal, or the shape of a derived value. It leaves
 * to the server what only the server knows: that the two sides of a comparison share a
 * component.
 */
export function checkDerived(
	text: string,
	find: FindAttribute,
	findMeasure: FindMeasure,
	framework: string,
): { shape: Shape } | { refusal: SyntaxRefusal } {
	const syntax = syntaxRefusal(text, "derived");
	if (syntax !== undefined) {
		return { refusal: syntax };
	}
	const tree = new ExpressionParser(tokenStream(text)).expression();
	return settle(() => {
		const node = buildExpression(tree);
		const checked = checkValue(node, {
			find,
			findMeasure,
			framework,
			derived: true,
		});
		if (isKnown(checked.hours) && checked.hours !== 0 && checked.hours !== 1) {
			throw refuse("hours_result", { position: startOf(node), end: node.end });
		}
		return checked.shape;
	});
}

function settle(
	read: () => Shape,
): { shape: Shape } | { refusal: SyntaxRefusal } {
	try {
		return { shape: read() };
	} catch (error) {
		if (error instanceof CheckRefusal) {
			return { refusal: error.refusal };
		}
		throw error;
	}
}

function checkValue(node: Node, rules: Rules): Checked {
	const checked = check(node, rules);
	if (checked.isCondition) {
		throw refuse("condition_here", { position: startOf(node), end: node.end });
	}
	return checked;
}

function checkTest(node: Node, rules: Rules, word: string): Checked {
	const checked = check(node, rules);
	if (!checked.isCondition) {
		throw refuse(
			"condition_wanted",
			{ position: startOf(node), end: node.end },
			{ word },
		);
	}
	return checked;
}

function check(node: Node, rules: Rules): Checked {
	switch (node.kind) {
		case "number":
			return SCALAR;
		case "negation":
			return checkValue(node.operand, rules);
		case "operation": {
			const left = checkValue(node.left, rules);
			const right = checkValue(node.right, rules);
			if (!rules.derived) {
				if (node.operator.name === "*" && left.variable && right.variable) {
					throw refuse("product", node.operator);
				}
				if (node.operator.name === "/" && right.variable) {
					throw refuse("divisor", node.operator, { name: right.variable });
				}
			}
			const operator = node.operator.name;
			if (operator === "+" || operator === "-") {
				refuseOtherHours(left, right, "energy_and_power", node.operator);
			}
			return {
				...combine(left, right, node.operator),
				hours: calculateHours(operator, left.hours, right.hours),
			};
		}
		case "comparison":
		case "logical":
		case "not":
			return checkCondition(node, rules);
		case "call":
			return checkCall(node, rules);
		case "quantity":
			return checkQuantity(node, rules);
		case "selection":
			throw refuse("selection", node, { type: node.type });
	}
}

// A side with no time dimension agrees with any other.
function refuseOtherHours(
	left: Checked,
	right: Checked,
	key: keyof typeof messages.checks,
	where: Span,
): void {
	if (
		isKnown(left.hours) &&
		isKnown(right.hours) &&
		left.hours !== right.hours
	) {
		throw refuse(key, where);
	}
}

function checkCondition(
	node: Extract<Node, { kind: "comparison" | "logical" | "not" }>,
	rules: Rules,
): Checked {
	if (!rules.derived) {
		throw refuse("condition_in_constraint", {
			position: startOf(node),
			end: node.end,
		});
	}
	const joined = (() => {
		switch (node.kind) {
			case "comparison": {
				const left = checkValue(node.left, rules);
				const right = checkValue(node.right, rules);
				refuseOtherHours(
					left,
					right,
					"energy_and_power_comparison",
					node.operator,
				);
				return combine(left, right, node.operator);
			}
			case "logical":
				return combine(
					checkTest(node.left, rules, node.operator.name),
					checkTest(node.right, rules, node.operator.name),
					node.operator,
				);
			case "not":
				return checkTest(node.operand, rules, "not");
		}
	})();
	return {
		...joined,
		isCondition: true,
		hours: joined.shape.time ? 0 : undefined,
	};
}

// `where` marks what joins the two: an operator, a sense, or a call.
function combine(left: Checked, right: Checked, where: Span): Checked {
	return {
		shape: {
			components: left.shape.components || right.shape.components,
			time: left.shape.time || right.shape.time,
			window: sharedWindow(left.shape, right.shape, where),
		},
		variable: left.variable ?? right.variable,
	};
}

// A side over a window joins a side with no time, or one over the same window.
function sharedWindow(
	left: Shape,
	right: Shape,
	where: Span,
): string | undefined {
	if (left.window === right.window) {
		return left.window;
	}
	if (left.window !== undefined && right.window !== undefined) {
		throw refuse("window_and_window", where, {
			left: windowNoun(left.window),
			right: windowNoun(right.window),
		});
	}
	const [windowed, other] =
		left.window !== undefined ? [left, right] : [right, left];
	const window = windowed.window ?? "";
	if (other.time) {
		throw refuse("window_and_timesteps", where, {
			each: windowNoun(window),
			window,
		});
	}
	return window;
}

// What follows "for each" in a message.
function windowNoun(window: string): string {
	return PERIODS.includes(window)
		? window
		: messages.checks.rolling_window.replaceAll("{window}", window);
}

function checkCall(
	node: Extract<Node, { kind: "call" }>,
	rules: Rules,
): Checked {
	const { fn, over } = node;
	const { derived } = rules;
	const measure =
		signatureOf(fn) === undefined ? rules.findMeasure(fn) : undefined;
	if (!derived && (measure !== undefined || fn === OBJECTIVE)) {
		throw refuse("measure", node, { function: fn });
	}
	if (isInGroup("run_level", fn)) {
		if (over !== undefined) {
			throw refuse("over_function", over, { function: fn });
		}
		refuseArity(node, fn);
		return SCALAR;
	}
	if (measure !== undefined) {
		return checkMeasure(node, measure);
	}
	if (fn === "where") {
		return checkWhere(node, rules);
	}
	if (!isInGroup("collapsing", fn) && !isInGroup("inputs_only", fn)) {
		throw refuse("unknown_function", node, {
			function: fn,
			framework: rules.framework,
		});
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
		refuseOver(over, node.window, derived);
	}
	const argument = check(first, rules);
	if (argument.isCondition && !isInGroup("conditional", fn)) {
		throw refuse("condition_here", {
			position: startOf(first),
			end: first.end,
		});
	}
	if (!derived && isInGroup("inputs_only", fn) && argument.variable) {
		throw refuse("inputs_only", node, {
			function: fn,
			name: argument.variable,
		});
	}
	if (isInGroup("elementwise", fn)) {
		return argument;
	}
	const { shape } = argument;
	const collapsesTime = shape.time && over?.name !== "components";
	if (collapsesTime && shape.window !== undefined) {
		throw refuse("window_reduced", node, {
			each: windowNoun(shape.window),
			function: fn,
		});
	}
	if (
		collapsesTime &&
		WEIGHTED.has(fn) &&
		!Number.isNaN(argument.hours) &&
		argument.hours !== 0 &&
		argument.hours !== 1
	) {
		throw refuse("hours", node, { function: fn });
	}
	if (over !== undefined && node.window !== undefined) {
		if (!shape.time) {
			throw refuse("window_no_time", over, { window: node.window });
		}
		return {
			shape: { components: shape.components, time: true, window: node.window },
			variable: argument.variable,
		};
	}
	if (over?.name === "components") {
		return {
			shape: { components: false, time: shape.time, window: shape.window },
			variable: argument.variable,
			hours: argument.hours,
		};
	}
	const kept =
		over?.name === "time"
			? { components: shape.components, time: false }
			: { components: false, time: false };
	return { shape: kept, variable: argument.variable };
}

function refuseOver(
	over: Name,
	window: string | undefined,
	derived: boolean,
): void {
	if (window === undefined) {
		if (over.name !== "components" && over.name !== "time") {
			throw refuse(derived ? "over_in_derived" : "over", over);
		}
		return;
	}
	if (derived) {
		throw refuse("window_in_derived", over, { window });
	}
}

function checkWhere(
	node: Extract<Node, { kind: "call" }>,
	rules: Rules,
): Checked {
	if (!rules.derived) {
		throw refuse("condition_in_constraint", node);
	}
	if (node.over !== undefined) {
		throw refuse("over_function", node.over, { function: node.fn });
	}
	refuseArity(node, node.fn);
	const [condition, ...values] = node.args as [Node, ...Node[]];
	let hours: number | undefined;
	let joined = checkTest(condition, rules, "where");
	const conditionHours = joined.hours;
	let first: Checked | undefined;
	for (const value of values) {
		const checked = checkValue(value, rules);
		if (first !== undefined) {
			refuseOtherHours(first, checked, "energy_and_power_where", node);
		}
		first ??= checked;
		hours = calculateHours("+", hours, checked.hours);
		joined = combine(joined, checked, node);
	}
	return { ...joined, hours: hours ?? conditionHours };
}

function checkMeasure(
	node: Extract<Node, { kind: "call" }>,
	measure: MeasureFacts,
): Checked {
	const { fn } = node;
	if (node.over !== undefined) {
		throw refuse("over_function", node.over, { function: fn });
	}
	if (node.args.length > 1) {
		throw refuse("arguments", node, { function: fn });
	}
	const [selection] = node.args;
	const energy = measure.isBuiltIn ? UNKNOWN_HOURS : 1;
	const hours = measure.overTime ? energy : undefined;
	if (selection === undefined) {
		return {
			shape: { components: true, time: measure.overTime },
			variable: undefined,
			hours,
		};
	}
	if (selection.kind !== "selection") {
		throw refuse("measure_selection", node, { function: fn });
	}
	const types = measure.componentTypes;
	if (types !== undefined && !types.includes(selection.type)) {
		throw refuse("measure_type", node, {
			function: fn,
			types: [...types]
				.sort()
				.map((type) => `\`${type}\``)
				.join(" or "),
		});
	}
	return {
		shape: {
			components: !isOneName(selection.filters),
			time: measure.overTime,
		},
		variable: undefined,
		hours,
	};
}

function refuseArity(node: Extract<Node, { kind: "call" }>, fn: string): void {
	const key = findArityMessage(fn, node.args.length);
	if (key !== undefined) {
		throw refuse(key as keyof typeof messages.checks, node, { function: fn });
	}
}

function checkQuantity(
	node: Extract<Node, { kind: "quantity" }>,
	{ find, derived }: Rules,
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
	if (found.kind === "result" && !derived) {
		throw resultRefusal(find, owner, attribute, node.attribute);
	}
	return {
		shape: { components: !isOneName(node.filters), time: found.overTime },
		variable: found.kind === "variable" ? `${owner}.${attribute}` : undefined,
		hours: found.overTime ? 0 : undefined,
	};
}

/**
 * Whether a selection names one component: only `Type["name"]` or `Type[name="x"]` does,
 * so a shape never depends on the data.
 */
export function isOneName(filters: Filter[]): boolean {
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
	const paired = find(type, attribute)?.pairedInput;
	if (paired !== undefined && find(type, paired)?.kind === "variable") {
		return refuse("result_of", where, {
			name,
			variable: `${type}.${paired}`,
		});
	}
	return refuse("result", where, { name });
}

function refuse(
	key: keyof typeof messages.checks,
	{ position, end }: Span,
	values: Record<string, string> = {},
): CheckRefusal {
	const message = Object.entries(values).reduce(
		(text, [name, value]) => text.replaceAll(`{${name}}`, () => value),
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

function buildCondition(node: ConditionContext | ConjunctionContext): Node {
	const children = node.children;
	let built = buildLogical(children[0] as ParserRuleContext);
	for (let index = 1; index + 1 < children.length; index += 2) {
		const { symbol } = children[index] as unknown as { symbol: Token };
		const operand = children[index + 1] as ParserRuleContext;
		built = {
			kind: "logical",
			operator: {
				name: symbol.text ?? "",
				position: symbol.start,
				end: symbol.stop + 1,
			},
			left: built,
			right: buildLogical(operand),
			position: symbol.start,
			end: endOf(operand),
		};
	}
	return built;
}

function buildLogical(node: ParserRuleContext): Node {
	if (node instanceof ConjunctionContext) {
		return buildCondition(node);
	}
	const inversion = node as InversionContext;
	const negated = inversion.inversion();
	if (negated !== null) {
		return {
			kind: "not",
			operand: buildLogical(negated),
			position: start(inversion),
			end: endOf(inversion),
		};
	}
	const comparison = inversion.comparison() as ComparisonContext;
	const [first, second] = comparison.expression();
	const left = buildExpression(first as ExpressionContext);
	const comparator = comparison.comparator();
	if (comparator === null) {
		return left;
	}
	return {
		kind: "comparison",
		operator: {
			name: comparator.getText(),
			position: start(comparator),
			end: endOf(comparator),
		},
		left,
		right: buildExpression(second as ExpressionContext),
		position: start(comparator),
		end: endOf(comparison),
	};
}

function buildCall(
	name: HeadContext,
	node: ArgumentsContext,
	end: number,
): Node {
	const args: Node[] = [];
	let over: Name | undefined;
	let window: string | undefined;
	for (const argument of node.argument()) {
		const inner = argument.condition();
		if (inner !== null) {
			args.push(buildCondition(inner));
		} else {
			const written = argument.window() as WindowContext;
			over = {
				name: written.name().getText(),
				position: start(written),
				end: endOf(written),
			};
			window = findWindow(written);
		}
	}
	return {
		kind: "call",
		fn: resolveAlias(name.getText()),
		args,
		over,
		window,
		position: start(name),
		end,
	};
}

// Undefined for a dimension, and for a name that is neither, which the check refuses.
function findWindow(node: WindowContext): string | undefined {
	const name = node.name().getText();
	const size = node.NUMBER();
	if (size !== null) {
		return name === ROLLING
			? `${ROLLING}(${BigInt(size.getText())})`
			: undefined;
	}
	return PERIODS.includes(name) ? name : undefined;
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
		return { kind: "selection", type: type.getText(), filters, position, end };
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

function startOf(node: Node): number {
	return node.kind === "operation" ||
		node.kind === "comparison" ||
		node.kind === "logical"
		? startOf(node.left)
		: node.position;
}

function start(node: ParserRuleContext): number {
	return node.start?.start ?? 0;
}

function nameOf(node: NameContext): Name {
	return { name: node.getText(), position: start(node), end: endOf(node) };
}
