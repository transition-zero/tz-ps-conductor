import { formatCount } from "#/lib/format-number";

export const IMPORT_CAP = 20_000_000;

export const NOT_IMPORTED = "";

const key = (name: string) => name.trim().toLowerCase();

// A name ignoring case and surrounding spaces; two components equal under that are
// matched by their exact name only.
export function matchByName(
	headers: readonly (string | undefined)[],
	components: readonly string[],
): (string | undefined)[] {
	const byKey = new Map<string, string[]>();
	for (const name of components) {
		byKey.set(key(name), [...(byKey.get(key(name)) ?? []), name]);
	}
	const exact = new Set(components);
	return headers.map((header) => {
		if (header === undefined) {
			return undefined;
		}
		if (exact.has(header)) {
			return header;
		}
		const found = byKey.get(key(header));
		return found?.length === 1 ? found[0] : undefined;
	});
}

export function listed(names: readonly string[], shown = 3): string {
	const named = names.slice(0, shown);
	const more = names.length - named.length;
	if (more > 0) {
		return `${named.join(", ")} and ${formatCount(more)} more`;
	}
	return named.length <= 1
		? (named[0] ?? "")
		: `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
}
