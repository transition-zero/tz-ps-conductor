import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import { typeLabel } from "@/features/networks/utils";

export const namesType = (type: ComponentTypeSummary, word: string) =>
	word !== "" &&
	[typeLabel(type.url_token), type.component_type].some((each) =>
		each.toLowerCase().startsWith(word.toLowerCase()),
	);

/**
 * The types a component search looks in and the text it looks for: a first word that
 * names a type narrows the search to that type, with the rest as the text.
 * @example scopeSearch("Bus NI", types) // { types: [buses], text: "NI" }
 */
export function scopeSearch(
	needle: string,
	types: readonly ComponentTypeSummary[],
): { types: readonly ComponentTypeSummary[]; text: string } {
	const [first = "", ...rest] = needle.trim().split(/\s+/);
	const scoped =
		rest.length > 0 ? types.filter((type) => namesType(type, first)) : [];
	return scoped.length > 0
		? { types: scoped, text: rest.join(" ") }
		: { types, text: needle.trim() };
}
