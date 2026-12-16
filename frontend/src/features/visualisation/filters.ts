import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import {
	buildSelection,
	isOneName,
} from "@tz-ps-conductor/sdk/expressions/check";
import {
	type ConstraintContext,
	ExpressionParser,
	FactorContext,
} from "@tz-ps-conductor/sdk/expressions/generated/ExpressionParser";
import { tokenStream } from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ComponentTypeDescription,
	FieldDescription,
	FilterConditionOperator,
	ValueFilter,
} from "@tz-ps-conductor/sdk/generated/model";
import { typeNoun } from "@/features/networks/utils";
import type { ChartPreset } from "@/features/visualisation/cards";
import { type ChartSettings, typesRead } from "@/features/visualisation/utils";

/**
 * A saved filter row. A comparison's `values` hold one number, as typed; a membership
 * row's null is the components with no value.
 */
export interface ChartFilterCondition {
	readonly id: string;
	readonly key: string;
	readonly operator: FilterConditionOperator;
	readonly values: readonly (string | null)[];
}

export interface ChartFilter {
	readonly match: "all" | "any";
	readonly conditions: readonly ChartFilterCondition[];
}

/**
 * What the words need beyond the card: field names and units, carrier names, the
 * network's framework and its presets, whose titles a card made from one takes.
 */
export interface FilterWords {
	descriptions: readonly ComponentTypeDescription[];
	carriers: ReadonlyMap<string, { label?: string }>;
	framework: string;
	presets: readonly ChartPreset[];
}

const LOWER = new Set<FilterConditionOperator>([">", ">="]);
const UPPER = new Set<FilterConditionOperator>(["<", "<="]);
const COMPARISONS = new Set<FilterConditionOperator>([
	...LOWER,
	...UPPER,
	"=",
	"!=",
]);

export const isComparison = (operator: FilterConditionOperator) =>
	COMPARISONS.has(operator);

// The box takes digits, one decimal point and a leading minus.
// shortcut: a comma is read only as a thousands separator, which a decimal-comma
// locale writes otherwise; read the locale's separators once the app offers one.
const typedNumber = (text: string | null | undefined) => {
	if (
		text == null ||
		!/^-?(\d{1,3}(,\d{3})+|\d+)?(\.\d*)?$/.test(text) ||
		!/\d/.test(text)
	)
		return undefined;
	const number = text.replaceAll(",", "");
	return Number.isFinite(Number(number)) ? number : undefined;
};

/** Whether a row narrows the chart: a value chosen, or a number in its box. */
export const isApplied = ({
	operator,
	values,
}: Pick<ChartFilterCondition, "operator" | "values">) =>
	isComparison(operator)
		? typedNumber(values[0]) !== undefined
		: values.length > 0;

type Tree = ConstraintContext["children"][number];

// A reference that names one component, as `Type["g1"]`, the server leaves unfiltered.
function narrows(expression: string, type: string) {
	const parser = new ExpressionParser(tokenStream(expression));
	parser.removeErrorListeners();
	const visit = (node: Tree): boolean => {
		if (node instanceof FactorContext && node.arguments() === null) {
			const reference = node.reference();
			if (reference !== null && node.head()?.getText() === type) {
				const selection = reference.selection();
				return selection === null || !isOneName(buildSelection(selection));
			}
		}
		return ((node as { children?: Tree[] }).children ?? []).some(visit);
	};
	return visit(parser.constraint());
}

const UNFILTERABLE = new Map<string, "named" | "types" | null>();

/**
 * Why a filter cannot narrow the card: "framework" on a network that is not PyPSA,
 * "value" for no value, "named" for one that reads only named components, "types" for
 * one that does not read the card's one type. Undefined when it can.
 */
export function unfilterable(
	{ value, componentType }: ChartSettings,
	framework: string,
): "framework" | "value" | "named" | "types" | undefined {
	if (framework.toLowerCase() !== "pypsa") return "framework";
	if (value === null) return "value";
	const key = `${componentType}\n${value.expression}`;
	let answer = UNFILTERABLE.get(key);
	if (answer === undefined) {
		const read = typesRead(value.expression);
		answer =
			read.length !== 1 || read[0] !== componentType
				? "types"
				: narrows(value.expression, componentType)
					? null
					: "named";
		// A render asks several times per card, and each answer costs three parses.
		if (UNFILTERABLE.size >= 500)
			UNFILTERABLE.delete(UNFILTERABLE.keys().next().value ?? "");
		UNFILTERABLE.set(key, answer);
	}
	return answer ?? undefined;
}

export const isFilterable = (settings: ChartSettings, framework: string) =>
	unfilterable(settings, framework) === undefined;

/** The rows the card applies: none on a card a filter cannot narrow. */
export function appliedConditions(settings: ChartSettings, framework: string) {
	const applied = settings.filter.conditions.filter(isApplied);
	return applied.length > 0 && isFilterable(settings, framework) ? applied : [];
}

/** The request's `filter`, or undefined while no row is applied. */
export function valueFilter(
	settings: ChartSettings,
	framework: string,
): ValueFilter | undefined {
	const applied = appliedConditions(settings, framework);
	if (applied.length === 0) return undefined;
	return {
		component_type: settings.componentType,
		match: settings.filter.match,
		conditions: applied.map(plain),
	};
}

const plain = ({
	key,
	operator,
	values,
}: Pick<ChartFilterCondition, "key" | "operator" | "values">) => ({
	key,
	operator,
	values: isComparison(operator) ? [typedNumber(values[0]) ?? ""] : [...values],
});

/**
 * A stored filter as a panel saves it: each applied row as the request sends it, each
 * row the card does not apply as the user left it.
 */
export const savedFilter = (filter: ValueFilter | null): ValueFilter | null =>
	filter && {
		...filter,
		conditions: (filter.conditions ?? []).map((condition) =>
			isApplied(condition) ? plain(condition) : condition,
		),
	};

/** A stored filter as a request sends it: its applied rows only, numbers made plain. */
export function sentFilter(
	filter: ValueFilter | null,
): ValueFilter | undefined {
	const applied = filter?.conditions?.filter(isApplied) ?? [];
	return filter && applied.length > 0
		? { ...filter, conditions: applied.map(plain) }
		: undefined;
}

type Kind = "carrier" | "text" | "bus" | "through" | "number" | "bool";
const ORDER: readonly Kind[] = [
	"carrier",
	"text",
	"bus",
	"through",
	"number",
	"bool",
];

interface Row {
	condition: ChartFilterCondition;
	kind: Kind;
	label: string;
	noun: string;
	unit: string | null;
	// The field a row reads through, as "from bus", or "".
	reference: string;
	// A row that says which bus field, or which end, it is.
	labelled: boolean;
}

const PLURALS: Readonly<Record<string, MessageDescriptor>> = {
	bus: msg`buses`,
	country: msg`countries`,
};

/** A field's noun, such as "carrier", for `count` of them: "carriers" for 2. */
export function nounFor(i18n: I18n, noun: string, count: number) {
	const own = PLURALS[noun];
	// shortcut: a field's own plural is its name plus "s" in any language, as the
	// registry gives no plural; ask the registry for one when the app is translated.
	return count === 1 ? noun : own ? i18n._(own) : `${noun}s`;
}

export interface FilterField {
	key: string;
	label: string;
	noun: string;
	/** The plural of the type a reference names, as "buses" for "From bus". */
	plural?: string;
	unit: string | null;
	kind: "text" | "bool" | "number";
}

export interface FilterFieldGroup {
	// The reference field's name in lower case, as "bus"; null for the type's own fields.
	through: string | null;
	fields: FilterField[];
}

const offered = (field: FieldDescription) =>
	!field.is_output && field.series_support === "none";

const filterField = (
	field: FieldDescription,
	key: string,
	label: string,
	descriptions: readonly ComponentTypeDescription[],
): FilterField => ({
	key,
	label,
	noun: field.display_name.toLocaleLowerCase(),
	plural: pluralOf(field, descriptions),
	unit: field.unit,
	kind:
		field.value_type === "bool"
			? "bool"
			: field.value_type === "string"
				? "text"
				: "number",
});

function pluralOf(
	field: FieldDescription,
	descriptions: readonly ComponentTypeDescription[],
) {
	const reference = field.references;
	const token =
		reference?.kind === "component" && reference.component_types.length === 1
			? descriptions.find(
					({ component_type }) =>
						component_type === reference.component_types[0],
				)?.url_token
			: undefined;
	return token === undefined ? undefined : typeNoun(token);
}

/** The one type a reference names, which a filter can follow; undefined for any other field. */
export function followedType(field: FieldDescription): string | undefined {
	const reference = field.references;
	return reference?.kind === "component" &&
		reference.component_types.length === 1 &&
		reference.type_from_field === null
		? reference.component_types[0]
		: undefined;
}

/**
 * What a row can filter on: the type's input fields that hold one value per component,
 * then, for each reference a selection can follow (one component type, not chosen by
 * another field), that type's fields under the same rule.
 */
export function filterFields(
	type: string,
	descriptions: readonly ComponentTypeDescription[],
): FilterFieldGroup[] {
	const fieldsOf = (name: string | undefined) =>
		(
			descriptions.find(({ component_type }) => component_type === name)
				?.fields ?? []
		).filter(offered);
	const own = fieldsOf(type);
	return [
		{
			through: null,
			fields: own.map((field) =>
				filterField(field, field.name, field.display_name, descriptions),
			),
		},
		...own.flatMap((field) => {
			const target = followedType(field);
			if (target === undefined) return [];
			const through = field.display_name.toLocaleLowerCase();
			const fields = fieldsOf(target).map((target) =>
				filterField(
					target,
					`${field.name}.${target.name}`,
					`${field.display_name} ${target.display_name.toLocaleLowerCase()}`,
					descriptions,
				),
			);
			return fields.length > 0 ? [{ through, fields }] : [];
		}),
	];
}

// `or` only with two rows or more: one row in "or" mode reads as in "and" mode.
function rowsOf(
	i18n: I18n,
	settings: ChartSettings,
	{ descriptions, framework }: FilterWords,
) {
	const fieldsOf = (type: string | undefined) =>
		descriptions.find(({ component_type }) => component_type === type)
			?.fields ?? [];
	const rows = appliedConditions(settings, framework).map((condition): Row => {
		const [first = "", step] = condition.key.split(".");
		const own = fieldsOf(settings.componentType).find(
			({ name }) => name === first,
		);
		const leaf =
			step === undefined
				? own
				: fieldsOf(own?.references?.component_types[0]).find(
						({ name }) => name === step,
					);
		const name = (leaf?.display_name ?? step ?? first).toLocaleLowerCase();
		const field = own?.display_name ?? first;
		const label = step === undefined ? field : i18n._(msg`${field} ${name}`);
		const kind: Kind = isComparison(condition.operator)
			? "number"
			: leaf?.value_type === "bool"
				? "bool"
				: step !== undefined
					? "through"
					: first === "carrier"
						? "carrier"
						: own?.references?.component_types.includes("Bus")
							? "bus"
							: "text";
		return {
			condition,
			kind,
			label,
			noun: name,
			unit: leaf?.unit ?? null,
			reference:
				step === undefined
					? ""
					: (own?.display_name ?? first).toLocaleLowerCase(),
			labelled: false,
		};
	});
	const or = settings.filter.match === "any" && rows.length > 1;
	const buses = rows.filter(({ kind }) => kind === "bus").length;
	const leaf = (row: Row) => row.condition.key.split(".")[1];
	// A row through a reference says its end beside a row it would read the same as.
	const labelled = (row: Row) =>
		row.kind === "bus"
			? or || buses > 1
			: row.reference !== "" &&
				(or ||
					rows.some(
						(other) =>
							other !== row &&
							((other.reference !== "" && leaf(other) === leaf(row)) ||
								other.noun === row.noun),
					));
	return {
		or,
		rows: ORDER.flatMap((kind) =>
			rows
				.filter((row) => row.kind === kind)
				.map((row) => ({ ...row, labelled: labelled(row) })),
		),
	};
}

function joined(i18n: I18n, items: readonly string[], or = false) {
	const last = items.at(-1) ?? "";
	if (items.length < 2) return last;
	const rest = items.slice(0, -1).join(", ");
	return or
		? i18n._(msg`${rest} or ${last}`)
		: i18n._(msg`${rest} and ${last}`);
}

const singular = (i18n: I18n, row: Row) =>
	row.kind === "bus" ? i18n._(msg`bus`) : row.noun;

const named = (row: Row) =>
	row.condition.values.filter((value) => value !== null).length;

function counted(i18n: I18n, row: Row) {
	const count = named(row);
	const plain = nounFor(i18n, row.noun, count);
	const end = row.labelled ? row.reference : "";
	const noun = end === "" ? plain : i18n._(msg`${end} ${plain}`);
	const number = i18n.number(count);
	const some =
		row.kind === "bus"
			? i18n._(
					msg({ message: plural(count, { one: "# bus", other: "# buses" }) }),
				)
			: i18n._(msg`${number} ${noun}`);
	if (!row.condition.values.includes(null)) return some;
	const { noun: field } = row;
	const one = end === "" ? singular(i18n, row) : i18n._(msg`${end} ${field}`);
	const none = i18n._(msg`no ${one}`);
	if (count === 0) return none;
	return row.condition.operator === "not in"
		? i18n._(msg`${some} and ${none}`)
		: i18n._(msg`${some} or ${none}`);
}

function buses(i18n: I18n, row: Row, labelled: boolean) {
	const out = row.condition.operator === "not in";
	const one = singular(i18n, row);
	const phrase =
		named(row) === 0
			? out
				? i18n._(msg`with any ${one}`)
				: i18n._(msg`with no ${one}`)
			: out
				? i18n._(msg`excluding ${counted(i18n, row)}`)
				: i18n._(msg`at ${counted(i18n, row)}`);
	const label = row.label.toLocaleLowerCase();
	return labelled ? i18n._(msg`${label} ${phrase}`) : phrase;
}

function valueName(
	i18n: I18n,
	row: Row,
	words: FilterWords,
	value: string | null,
) {
	if (value === null) {
		const one = singular(i18n, row);
		return i18n._(msg`no ${one}`);
	}
	if (value === "") return i18n._(msg`empty text`);
	if (row.kind === "carrier")
		return (words.carriers.get(value)?.label ?? value).toLocaleLowerCase();
	if (row.kind === "bool")
		return value === "True" ? i18n._(msg`yes`) : i18n._(msg`no`);
	return value;
}

function values(
	i18n: I18n,
	row: Row,
	words: FilterWords,
	most: number,
	or = false,
) {
	const { values } = row.condition;
	return values.length > most
		? counted(i18n, row)
		: joined(
				i18n,
				values.map((value) => valueName(i18n, row, words, value)),
				or,
			);
}

function amount(i18n: I18n, row: Row, text: string | null | undefined) {
	const number = Number(typedNumber(text));
	if (row.unit === "MW" && Math.abs(number) >= 1000) {
		const gigawatts = i18n.number(number / 1000, { maximumFractionDigits: 1 });
		return i18n._(msg`${gigawatts} GW`);
	}
	const value = i18n.number(number, { maximumSignificantDigits: 15 });
	const unit = row.unit;
	return unit === null ? value : i18n._(msg`${value} ${unit}`);
}

function comparison(i18n: I18n, row: Row) {
	const value = amount(i18n, row, row.condition.values[0]);
	const words: Record<string, MessageDescriptor> = {
		">": msg`over ${value}`,
		">=": msg`at least ${value}`,
		"<": msg`under ${value}`,
		"<=": msg`at most ${value}`,
		"=": msg`of ${value}`,
		"!=": msg`other than ${value}`,
	};
	const said = words[row.condition.operator];
	return said ? i18n._(said) : value;
}

function numberPhrases(i18n: I18n, rows: readonly Row[]) {
	return rows.flatMap((row, index) => {
		const same = rows.filter(
			(each) => each.condition.key === row.condition.key,
		);
		const low = same.find(({ condition }) => LOWER.has(condition.operator));
		const high = same.find(({ condition }) => UPPER.has(condition.operator));
		const label = row.label.toLocaleLowerCase();
		if (same.length === 2 && low && high) {
			if (rows.indexOf(same[0] as Row) !== index) return [];
			const from = amount(i18n, low, low.condition.values[0]);
			const to = amount(i18n, high, high.condition.values[0]);
			return [i18n._(msg`${label} between ${from} and ${to}`)];
		}
		const compared = comparison(i18n, row);
		return [i18n._(msg`${label} ${compared}`)];
	});
}

function either(i18n: I18n, row: Row, words: FilterWords) {
	const label = row.label.toLocaleLowerCase();
	if (row.kind === "number") {
		const compared =
			row.condition.operator === "="
				? amount(i18n, row, row.condition.values[0])
				: comparison(i18n, row);
		return i18n._(msg`${label} is ${compared}`);
	}
	if (row.kind === "bus") return buses(i18n, row, true);
	const out = row.condition.operator === "not in";
	if (named(row) === 0)
		return out
			? i18n._(msg`${label} has a value`)
			: i18n._(msg`${label} has no value`);
	const most = out ? 2 : 3;
	const names = values(i18n, row, words, most, true);
	const many = row.condition.values.length > most;
	if (out)
		return many
			? i18n._(msg`${label} is not one of ${names}`)
			: i18n._(msg`${label} is not ${names}`);
	return many
		? i18n._(msg`${label} is one of ${names}`)
		: i18n._(msg`${label} is ${names}`);
}

// `comma`: "after" joins with ", " unless it is the first clause. `where` holds what
// follows "where": consecutive ones share one "where", and the next clause joins with
// ", ".
interface Clause {
	text: string;
	comma: "always" | "after" | "never";
	where?: string[];
}

function clause(i18n: I18n, row: Row, words: FilterWords): Clause {
	const out = row.condition.operator === "not in";
	const label = row.label.toLocaleLowerCase();
	if (row.kind === "bool") {
		const answer = values(i18n, row, words, 2, true);
		return {
			text: "",
			comma: "after",
			where: [i18n._(msg`${label} is ${answer}`)],
		};
	}
	if (row.kind === "bus")
		return {
			text: buses(i18n, row, row.labelled),
			comma: row.labelled
				? "after"
				: out && named(row) > 0
					? "always"
					: "never",
		};
	if (row.kind === "carrier" || (out && !row.labelled)) {
		const named = values(i18n, row, words, out ? 2 : 3);
		return out
			? { text: i18n._(msg`excluding ${named}`), comma: "always" }
			: { text: i18n._(msg`for ${named}`), comma: "never" };
	}
	return { text: "", comma: "after", where: [either(i18n, row, words)] };
}

/**
 * The clauses a card's applied rows add to its title, in the epic's order.
 *
 * @example filterTitle(i18n, "Capacity", settings, words) // "Capacity for solar at 2 buses"
 */
export function filterTitle(
	i18n: I18n,
	base: string,
	settings: ChartSettings,
	words: FilterWords,
): string {
	const { rows, or } = rowsOf(i18n, settings, words);
	if (rows.length === 0) return base;
	if (or) {
		const clauses = rows.map((row) => either(i18n, row, words));
		const all = clauses.reduce((held, each) =>
			i18n._(msg`${held}, or ${each}`),
		);
		return i18n._(msg`${base} where ${all}`);
	}
	const numbers = rows.filter(({ kind }) => kind === "number");
	const clauses: Clause[] = [];
	for (const row of rows) {
		if (row.kind === "number" && row !== numbers[0]) continue;
		let said: Clause;
		if (row.kind === "number") {
			const compared = joined(i18n, numberPhrases(i18n, numbers));
			said = { text: i18n._(msg`with ${compared}`), comma: "never" };
		} else said = clause(i18n, row, words);
		const last = clauses.at(-1);
		if (last?.where && said.where) last.where.push(...said.where);
		else clauses.push(said);
	}
	let title = base;
	clauses.forEach((said, at) => {
		const phrases = said.where && joined(i18n, said.where);
		const text = phrases ? i18n._(msg`where ${phrases}`) : said.text;
		title =
			clauses[at - 1]?.where ||
			said.comma === "always" ||
			(said.comma === "after" && at > 0)
				? i18n._(msg`${title}, ${text}`)
				: i18n._(msg`${title} ${text}`);
	});
	return title;
}

/** The caption's line for a card's applied rows, with no totals; undefined with none. */
export function filterCaption(
	i18n: I18n,
	settings: ChartSettings,
	words: FilterWords,
): string | undefined {
	const { rows, or } = rowsOf(i18n, settings, words);
	if (rows.length === 0) return undefined;
	const parts = rows.map((row) => {
		if (row.kind === "number") {
			const label = row.label.toLocaleLowerCase();
			const compared = comparison(i18n, row);
			return i18n._(msg`${label} ${compared}`);
		}
		if (row.kind === "bool") {
			const label = row.label.toLocaleLowerCase();
			const answer = values(i18n, row, words, 2, true);
			return i18n._(msg`${label}: ${answer}`);
		}
		if (row.kind === "bus" && row.labelled) return buses(i18n, row, true);
		const count = counted(i18n, row);
		if (row.condition.operator === "in") return count;
		const one = row.labelled
			? `${row.reference} ${row.noun}`
			: singular(i18n, row);
		return named(row) === 0
			? i18n._(msg`all with any ${one}`)
			: i18n._(msg`all but ${count}`);
	});
	const list = joined(i18n, parts);
	return or ? i18n._(msg`Any of: ${list}`) : i18n._(msg`Filtered to ${list}`);
}
