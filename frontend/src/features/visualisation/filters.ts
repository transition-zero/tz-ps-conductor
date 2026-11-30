import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import {
	type NamedReference,
	namedReferences,
} from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentTypeDescription,
	FilterConditionOperator,
	ValueFilter,
} from "@tz-ps-conductor/sdk/generated/model";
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

/** What the words need beyond the card: field names and units, and carrier names. */
export interface FilterWords {
	descriptions: readonly ComponentTypeDescription[];
	carriers: ReadonlyMap<string, { label?: string }>;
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
export const isApplied = ({ operator, values }: ChartFilterCondition) =>
	isComparison(operator)
		? typedNumber(values[0]) !== undefined
		: values.length > 0;

// `Type["g1"]` or `Type[name="g1"]`, which the server leaves unfiltered.
const ONE_NAME =
	/^\[\s*(?:("|')(?:\\.|(?!\1).)*\1|name\s*=\s*(?:("|')(?:\\.|(?!\2).)*\2|[\w.-]+))\s*\]/;

const namesOne = (expression: string, { type }: NamedReference) =>
	ONE_NAME.test([...expression].slice(type.end).join(""));

/**
 * Whether the card's value reads its one component type, through at least one reference
 * a filter narrows.
 */
export function isFilterable({ value, componentType }: ChartSettings) {
	if (value === null) return false;
	const read = typesRead(value.expression);
	return (
		read.length === 1 &&
		read[0] === componentType &&
		namedReferences(value.expression).some(
			(reference) =>
				reference.type.name === componentType &&
				!namesOne(value.expression, reference),
		)
	);
}

/** The rows the card applies: none on a card a filter cannot narrow. */
export function appliedConditions(settings: ChartSettings) {
	const applied = settings.filter.conditions.filter(isApplied);
	return applied.length > 0 && isFilterable(settings) ? applied : [];
}

/** The request's `filter`, or undefined while no row is applied. */
export function valueFilter(settings: ChartSettings): ValueFilter | undefined {
	const applied = appliedConditions(settings);
	if (applied.length === 0) return undefined;
	return {
		component_type: settings.componentType,
		match: settings.filter.match,
		conditions: applied.map(({ key, operator, values }) => ({
			key,
			operator,
			values: isComparison(operator)
				? [typedNumber(values[0]) ?? ""]
				: [...values],
		})),
	};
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
	country: boolean;
	// A bus row that says which bus field it is, as one of several.
	labelled: boolean;
}

const PLURALS: Readonly<Record<string, MessageDescriptor>> = {
	country: msg`countries`,
};

function rowsOf(settings: ChartSettings, { descriptions }: FilterWords) {
	const fieldsOf = (type: string | undefined) =>
		descriptions.find(({ component_type }) => component_type === type)
			?.fields ?? [];
	const rows = appliedConditions(settings).map((condition): Row => {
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
		const label =
			step === undefined
				? (own?.display_name ?? first)
				: `${own?.display_name ?? first} ${name}`;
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
			country: (step ?? first) === "country",
			labelled: false,
		};
	});
	const several = rows.filter(({ kind }) => kind === "bus").length > 1;
	return ORDER.flatMap((kind) =>
		rows
			.filter((row) => row.kind === kind)
			.map((row) => ({ ...row, labelled: several && kind === "bus" })),
	);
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

// "2 buses", then "or no bus" (or "and no bus" for "is none of") for a null value.
function counted(i18n: I18n, row: Row) {
	const count = named(row);
	const own = PLURALS[row.noun];
	// shortcut: a field's own plural is its name plus "s" in any language, as the
	// registry gives no plural; ask the registry for one when the app is translated.
	const noun = count === 1 ? row.noun : own ? i18n._(own) : `${row.noun}s`;
	const number = i18n.number(count);
	const some =
		row.kind === "bus"
			? i18n._(
					msg({ message: plural(count, { one: "# bus", other: "# buses" }) }),
				)
			: i18n._(msg`${number} ${noun}`);
	if (!row.condition.values.includes(null)) return some;
	const one = singular(i18n, row);
	const none = i18n._(msg`no ${one}`);
	if (count === 0) return none;
	return row.condition.operator === "not in"
		? i18n._(msg`${some} and ${none}`)
		: i18n._(msg`${some} or ${none}`);
}

// "at 2 buses", "with no bus", or "from bus at 2 buses" for a labelled row.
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
	if (value === null) return i18n._(msg`no value`);
	if (row.kind === "carrier")
		return (words.carriers.get(value)?.label ?? value).toLocaleLowerCase();
	if (row.kind === "bool")
		return value === "True" ? i18n._(msg`yes`) : i18n._(msg`no`);
	// shortcut: a country is its code, as `lint/no-intl.grit` bans Intl.DisplayNames;
	// name it once an exception to that rule is approved.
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

// "p nom over 100 MW", or one "between" for a lower and an upper bound on one field.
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
		const compared = comparison(i18n, row);
		return i18n._(msg`${label} is ${compared}`);
	}
	if (row.kind === "bus") return buses(i18n, row, true);
	const out = row.condition.operator === "not in";
	const most = out ? 2 : 3;
	const named = values(i18n, row, words, most, true);
	const many = row.condition.values.length > most;
	if (out)
		return many
			? i18n._(msg`${label} is not one of ${named}`)
			: i18n._(msg`${label} is not ${named}`);
	return many
		? i18n._(msg`${label} is one of ${named}`)
		: i18n._(msg`${label} is ${named}`);
}

// `comma`: "after" joins with ", " unless it is the first clause; `where` makes the
// next clause join with ", " too.
function clause(
	i18n: I18n,
	row: Row,
	words: FilterWords,
): { text: string; comma: "always" | "after" | "never"; where?: true } {
	const out = row.condition.operator === "not in";
	const label = row.label.toLocaleLowerCase();
	if (row.kind === "bool") {
		const answer = values(i18n, row, words, 2, true);
		return {
			text: i18n._(msg`where ${label} is ${answer}`),
			comma: "after",
			where: true,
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
	if (row.country) {
		const places = values(i18n, row, words, out ? 2 : 3);
		return {
			text: out ? i18n._(msg`outside ${places}`) : i18n._(msg`in ${places}`),
			comma: "never",
		};
	}
	if (row.kind === "carrier" || out) {
		const named = values(i18n, row, words, out ? 2 : 3);
		return out
			? { text: i18n._(msg`excluding ${named}`), comma: "always" }
			: { text: i18n._(msg`for ${named}`), comma: "never" };
	}
	const where = either(i18n, row, words);
	return { text: i18n._(msg`where ${where}`), comma: "after", where: true };
}

/**
 * The clauses a card's applied rows add to its title, in the epic's order.
 *
 * @example filterTitle(i18n, "Capacity", settings, words) // "Capacity for solar in DE"
 */
export function filterTitle(
	i18n: I18n,
	base: string,
	settings: ChartSettings,
	words: FilterWords,
): string {
	const rows = rowsOf(settings, words);
	if (rows.length === 0) return base;
	if (settings.filter.match === "any") {
		const clauses = rows.map((row) => either(i18n, row, words));
		const all = clauses.reduce((held, each) =>
			i18n._(msg`${held}, or ${each}`),
		);
		return i18n._(msg`${base} where ${all}`);
	}
	const numbers = rows.filter(({ kind }) => kind === "number");
	let title = base;
	let first = true;
	let afterWhere = false;
	for (const row of rows) {
		if (row.kind === "number" && row !== numbers[0]) continue;
		let said: ReturnType<typeof clause>;
		if (row.kind === "number") {
			const compared = joined(i18n, numberPhrases(i18n, numbers));
			said = { text: i18n._(msg`with ${compared}`), comma: "never" };
		} else said = clause(i18n, row, words);
		title =
			afterWhere ||
			said.comma === "always" ||
			(said.comma === "after" && !first)
				? `${title}, ${said.text}`
				: `${title} ${said.text}`;
		first = false;
		afterWhere = said.where === true;
	}
	return title;
}

/** The caption's line for a card's applied rows, with no totals; undefined with none. */
export function filterCaption(
	i18n: I18n,
	settings: ChartSettings,
	words: FilterWords,
): string | undefined {
	const rows = rowsOf(settings, words);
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
		const count = counted(i18n, row);
		if (row.condition.operator === "in") return count;
		const one = singular(i18n, row);
		return named(row) === 0
			? i18n._(msg`all with any ${one}`)
			: i18n._(msg`all but ${count}`);
	});
	const list = joined(i18n, parts);
	return settings.filter.match === "any"
		? i18n._(msg`Any of: ${list}`)
		: i18n._(msg`Filtered to ${list}`);
}
