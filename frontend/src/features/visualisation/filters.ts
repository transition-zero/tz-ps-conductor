import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
	ComponentTypeDescription,
	FilterConditionOperator,
	ValueFilter,
} from "@tz-ps-conductor/sdk/generated/model";
import type { ChartSettings } from "@/features/visualisation/utils";

export type FilterOperator = FilterConditionOperator;

/** A saved filter row; `values` hold one number, as typed, for a comparison. */
export interface ChartFilterCondition {
	id: string;
	key: string;
	operator: FilterOperator;
	values: string[];
}

export interface ChartFilter {
	match: "all" | "any";
	conditions: ChartFilterCondition[];
}

/** What the words need beyond the card: field names and units, and carrier names. */
export interface FilterWords {
	descriptions: readonly ComponentTypeDescription[];
	carriers: ReadonlyMap<string, { label?: string }>;
}

const NO_WORDS: FilterWords = { descriptions: [], carriers: new Map() };

const LOWER = new Set<FilterOperator>([">", ">="]);
const UPPER = new Set<FilterOperator>(["<", "<="]);
const COMPARISONS = new Set<FilterOperator>([...LOWER, ...UPPER, "=", "!="]);

export const isComparison = (operator: FilterOperator) =>
	COMPARISONS.has(operator);

// The box takes digits, one decimal point and a leading minus; commas are dropped.
const typedNumber = (text: string | undefined) => {
	const number = text?.replaceAll(",", "");
	return number !== undefined && /^-?(\d+\.?\d*|\.\d+)$/.test(number)
		? number
		: undefined;
};

/** Whether a row narrows the chart: a value chosen, or a number in its box. */
export const isApplied = ({ operator, values }: ChartFilterCondition) =>
	isComparison(operator)
		? typedNumber(values[0]) !== undefined
		: values.length > 0;

export const appliedConditions = (filter: ChartFilter) =>
	filter.conditions.filter(isApplied);

/** The request's `filter`, or undefined while no row is applied. */
export function valueFilter(settings: ChartSettings): ValueFilter | undefined {
	const applied = appliedConditions(settings.filter);
	if (applied.length === 0) return undefined;
	return {
		component_type: settings.componentType,
		match: settings.filter.match,
		conditions: applied.map(({ key, operator, values }) => ({
			key,
			operator,
			values: isComparison(operator) ? [typedNumber(values[0]) ?? ""] : values,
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
}

const PLURALS: Readonly<Record<string, MessageDescriptor>> = {
	bus: msg`buses`,
	country: msg`countries`,
};

function rowsOf(settings: ChartSettings, { descriptions }: FilterWords) {
	const fieldsOf = (type: string | undefined) =>
		descriptions.find(({ component_type }) => component_type === type)
			?.fields ?? [];
	const rows = appliedConditions(settings.filter).map((condition): Row => {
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
		};
	});
	return ORDER.flatMap((kind) => rows.filter((row) => row.kind === kind));
}

function joined(i18n: I18n, items: readonly string[], or = false) {
	const last = items.at(-1) ?? "";
	if (items.length < 2) return last;
	const rest = items.slice(0, -1).join(", ");
	return or
		? i18n._(msg`${rest} or ${last}`)
		: i18n._(msg`${rest} and ${last}`);
}

function counted(i18n: I18n, row: Row) {
	const count = row.condition.values.length;
	const number = i18n.number(count);
	const own = PLURALS[row.noun];
	const noun = count === 1 ? row.noun : own ? i18n._(own) : `${row.noun}s`;
	return i18n._(msg`${number} ${noun}`);
}

function valueName(i18n: I18n, row: Row, words: FilterWords, value: string) {
	if (row.kind === "carrier")
		return (words.carriers.get(value)?.label ?? value).toLocaleLowerCase();
	if (row.kind === "bool")
		return value === "True" ? i18n._(msg`yes`) : i18n._(msg`no`);
	// shortcut: a country is its code, as `lint/no-intl.grit` bans Intl.DisplayNames;
	// name it once an exception to that rule is approved.
	return value;
}

// Names the values up to `most`, and counts them beyond.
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

function amount(i18n: I18n, row: Row, text: string | undefined) {
	const number = Number(typedNumber(text));
	if (row.unit === "MW" && Math.abs(number) >= 1000) {
		const gigawatts = i18n.number(number / 1000, { maximumFractionDigits: 1 });
		return i18n._(msg`${gigawatts} GW`);
	}
	const value = i18n.number(number);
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

// "carrier is nuclear", one row in "or" mode.
function either(i18n: I18n, row: Row, words: FilterWords) {
	const label = row.label.toLocaleLowerCase();
	if (row.kind === "number") {
		const compared = comparison(i18n, row);
		return i18n._(msg`${label} ${compared}`);
	}
	const named = values(i18n, row, words, 3, true);
	const many = row.condition.values.length > 3;
	if (row.condition.operator === "not in")
		return many
			? i18n._(msg`${label} is not one of ${named}`)
			: i18n._(msg`${label} is not ${named}`);
	return many
		? i18n._(msg`${label} is one of ${named}`)
		: i18n._(msg`${label} is ${named}`);
}

// One clause in "and" mode; `comma` when it joins the title with ", ".
function clause(
	i18n: I18n,
	row: Row,
	words: FilterWords,
): { text: string; comma: "always" | "after" | "never" } {
	const out = row.condition.operator === "not in";
	const label = row.label.toLocaleLowerCase();
	if (row.kind === "bool") {
		const answer = values(i18n, row, words, 2, true);
		return { text: i18n._(msg`where ${label} is ${answer}`), comma: "after" };
	}
	if (row.kind === "bus") {
		const buses = counted(i18n, row);
		return out
			? { text: i18n._(msg`excluding ${buses}`), comma: "always" }
			: { text: i18n._(msg`at ${buses}`), comma: "never" };
	}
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
	return { text: i18n._(msg`where ${where}`), comma: "after" };
}

/**
 * The clauses a card's applied rows add to its title, in the epic's order.
 *
 * @example filterTitle(i18n, "Capacity", settings, words) // "Capacity for solar in Germany"
 */
export function filterTitle(
	i18n: I18n,
	base: string,
	settings: ChartSettings,
	words: FilterWords = NO_WORDS,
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
	for (const row of rows) {
		if (row.kind === "number" && row !== numbers[0]) continue;
		const compared = joined(i18n, numberPhrases(i18n, numbers));
		const { text, comma } =
			row.kind === "number"
				? { text: i18n._(msg`with ${compared}`), comma: "never" as const }
				: clause(i18n, row, words);
		title =
			comma === "always" || (comma === "after" && !first)
				? `${title}, ${text}`
				: `${title} ${text}`;
		first = false;
	}
	return title;
}

/** The caption's line for a card's applied rows, with no totals; undefined with none. */
export function filterCaption(
	i18n: I18n,
	settings: ChartSettings,
	words: FilterWords = NO_WORDS,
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
			const label = row.label;
			const answer = values(i18n, row, words, 2, true);
			return i18n._(msg`${label}: ${answer}`);
		}
		const count = counted(i18n, row);
		return row.condition.operator === "not in"
			? i18n._(msg`all but ${count}`)
			: count;
	});
	const list = joined(i18n, parts);
	return settings.filter.match === "any"
		? i18n._(msg`Any of: ${list}`)
		: i18n._(msg`Filtered to ${list}`);
}
