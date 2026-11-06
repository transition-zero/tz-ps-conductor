import { plural } from "#/lib/format-number";

/**
 * A record per name, where `nameKey` holds the list of names: a list gives each name
 * the value at its place, and any other value is shared. A list for each name of a
 * series is therefore a list of lists.
 */
export function expandColumnar(
	columns: Readonly<Record<string, unknown>>,
	nameKey = "name",
): Record<string, unknown>[] | { problem: string } {
	const names = columns[nameKey];
	if (!Array.isArray(names) || names.length === 0) {
		return { problem: "name lists no names." };
	}
	for (const [key, value] of Object.entries(columns)) {
		if (Array.isArray(value) && value.length !== names.length) {
			return {
				problem: `${key} lists ${plural(value.length, "value")} for ${plural(names.length, "name")}.`,
			};
		}
	}
	return names.map((_, index) =>
		Object.fromEntries(
			Object.entries(columns).map(([key, value]) => [
				key,
				Array.isArray(value) ? value[index] : value,
			]),
		),
	);
}
