import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import { typeLabel } from "@/features/networks/utils";

/**
 * Whether a non-empty `word` starts the type's label or singular name, ignoring case.
 * @example namesType(buses, "bus") // true
 */
export const namesType = (type: ComponentTypeSummary, word: string) =>
	word !== "" &&
	[typeLabel(type.url_token), type.component_type].some((each) =>
		each.toLowerCase().startsWith(word.toLowerCase()),
	);

export interface Named {
	type: ComponentTypeSummary;
	// The table's row key, which a rename in the draft leaves at the saved name.
	key: string;
	name: string;
	lower: string;
}

export interface TypeNames {
	type: ComponentTypeSummary;
	names: readonly Named[];
}

function firstHits(held: readonly TypeNames[], text: string, limit: number) {
	const starts: Named[] = [];
	const contains: Named[] = [];
	for (const { names } of held)
		for (const each of names) {
			if (starts.length === limit) return starts;
			if (each.lower.startsWith(text)) starts.push(each);
			else if (contains.length < limit && each.lower.includes(text))
				contains.push(each);
		}
	return [...starts, ...contains].slice(0, limit);
}

/**
 * Up to `limit` components holding the text, those starting with it first. A first word
 * that names a type ranks that type's hits for the rest first; the whole text is still
 * matched in every type.
 * @example searchComponents(held, "Bus NI", 8) // NI North, …, then "Bus NI - Scotland"
 */
export function searchComponents(
	held: readonly TypeNames[],
	needle: string,
	limit: number,
): Named[] {
	const whole = needle.trim();
	const [first = "", ...rest] = whole.split(/\s+/);
	const narrowed =
		rest.length > 0
			? firstHits(
					held.filter(({ type }) => namesType(type, first)),
					rest.join(" ").toLowerCase(),
					limit,
				)
			: [];
	const seen = new Set(narrowed);
	return [
		...narrowed,
		...firstHits(held, whole.toLowerCase(), limit).filter(
			(each) => !seen.has(each),
		),
	].slice(0, limit);
}
