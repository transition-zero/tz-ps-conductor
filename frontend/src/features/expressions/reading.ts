import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Filter } from "@tz-ps-conductor/sdk/expressions/check";
import type {
	AttributeWords,
	DescribeAttribute,
	DescribeMeasure,
	ReferenceAt,
} from "@tz-ps-conductor/sdk/expressions/reference";

const KINDS = {
	input: msg`An input.`,
	variable: msg`A variable.`,
	result: msg`A result.`,
};

// A filter's value keeps its quotes; a shorthand name comes without them.
const quoted = (value: string) =>
	value.length >= 2 && /^["']/.test(value) && value.at(-1) === value[0]
		? `"${value.slice(1, -1)}"`
		: `"${value}"`;

function listed(i18n: I18n, values: readonly string[]): string {
	const shown = values.map(quoted);
	const last = shown.at(-1) ?? "";
	if (shown.length < 2) return last;
	const rest = shown.slice(0, -1).join(", ");
	return i18n._(msg`${rest} or ${last}`);
}

function clause(i18n: I18n, filter: Filter): string {
	const { key: name, step } = filter;
	const key = step === undefined ? name : i18n._(msg`${name}'s ${step}`);
	const values = listed(i18n, filter.values);
	const value = filter.values[0] ?? "";
	switch (filter.operator) {
		case "=":
		case "in":
			return i18n._(msg`${key} is ${values}`);
		case "!=":
		case "not in":
			return i18n._(msg`${key} is not ${values}`);
		case "like":
			return i18n._(msg`${key} matches ${values}`);
		case "<":
			return i18n._(msg`${key} is below ${value}`);
		case "<=":
			return i18n._(msg`${key} is at most ${value}`);
		case ">":
			return i18n._(msg`${key} is above ${value}`);
		case ">=":
			return i18n._(msg`${key} is at least ${value}`);
		default:
			return `${key} ${filter.operator} ${values}`;
	}
}

function subjectOf(
	i18n: I18n,
	type: string,
	filters: readonly Filter[],
): string {
	const [only] = filters;
	if (only === undefined) {
		return i18n._(msg`every ${type}`);
	}
	if (filters.length === 1 && only.key === "name" && only.step === undefined) {
		if (only.operator === "=") {
			const name = quoted(only.values[0] ?? "");
			return i18n._(msg`${type} ${name}`);
		}
		if (only.operator === "in") {
			const names = listed(i18n, only.values);
			return i18n._(msg`each ${type} named ${names}`);
		}
	}
	const clauses = filters
		.map((filter) => clause(i18n, filter))
		.reduce((held, next) => i18n._(msg`${held} and ${next}`));
	return i18n._(msg`each ${type} whose ${clauses}`);
}

const capitalised = (locale: string, text: string) =>
	`${text.charAt(0).toLocaleUpperCase(locale)}${text.slice(1)}`;

/** The reference in words: what it reads, of which components, and what kind of value it is. */
export function readingOf(
	i18n: I18n,
	reference: ReferenceAt,
	wordsFor: DescribeAttribute,
	measureFor: DescribeMeasure,
): string {
	const subject = subjectOf(i18n, reference.type, reference.filters);
	const overTime = (words: { overTime: boolean } | undefined, text: string) =>
		words?.overTime ? i18n._(msg`${text}, at each timestep`) : text;
	if (reference.attribute === undefined) {
		if (reference.measure === undefined) {
			return `${capitalised(i18n.locale, subject)}.`;
		}
		const words = measureFor(reference.measure);
		const measure =
			words === undefined
				? reference.measure
				: `${reference.measure} (${words.unit})`;
		return `${capitalised(i18n.locale, overTime(words, i18n._(msg`${measure} of ${subject}`)))}.`;
	}
	const target =
		reference.step === undefined
			? undefined
			: wordsFor(reference.type, reference.step)?.references;
	const owner = reference.step === undefined ? reference.type : target;
	const words: AttributeWords | undefined =
		owner === undefined ? undefined : wordsFor(owner, reference.attribute);
	const label = words?.label ?? reference.attribute;
	const attribute = words?.unit ? `${label} (${words.unit})` : label;
	let read: string;
	if (reference.step === undefined) {
		read = i18n._(msg`${attribute} of ${subject}`);
	} else {
		const step =
			target === undefined ? reference.step : `${reference.step} (${target})`;
		read = i18n._(msg`${attribute} of the ${step} of ${subject}`);
	}
	const sentence = `${capitalised(i18n.locale, overTime(words, read))}.`;
	return words === undefined
		? sentence
		: `${sentence} ${i18n._(KINDS[words.kind])}`;
}
