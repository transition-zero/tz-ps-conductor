import { track } from "#/features/product-tips/track";
import type { Draft } from "../draft/draft";

const EVENT = {
	create: "component_added",
	update: "component_edited",
	delete: "component_deleted",
} as const;

export function trackSavedComponents(draft: Draft) {
	const counts = new Map<string, number>();
	for (const { op, type } of draft.entries) {
		const key = `${op}/${type}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	for (const [key, count] of counts) {
		const [op, type] = key.split("/") as [keyof typeof EVENT, string];
		track(EVENT[op], { component_type: type.toLowerCase(), count });
	}
}
