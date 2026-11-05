import { track } from "#/features/product-tips/track";

export function trackSeriesWritten(
	event: "series_uploaded" | "series_edited",
	types: Iterable<string>,
) {
	for (const type of new Set(types)) {
		track(event, { component_type: type.toLowerCase() });
	}
}

export function outputTable(type: string, attribute: string) {
	return `${type}.${attribute.split("[", 1)[0]}`.toLowerCase();
}
