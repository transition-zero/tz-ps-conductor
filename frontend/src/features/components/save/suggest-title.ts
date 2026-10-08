import type { Draft, DraftEntry } from "../draft/draft";
import { singular, type TypeNames, typeLabel } from "../type-label";

const VERBS: Record<DraftEntry["op"], string> = {
	create: "add",
	update: "edit",
	delete: "delete",
};

export function suggestTitle(draft: Draft, typeNames: TypeNames): string {
	const clauses = (Object.keys(VERBS) as DraftEntry["op"][]).flatMap((op) => {
		const counts = new Map<string, number>();
		for (const entry of draft.entries) {
			if (entry.op === op) {
				counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
			}
		}
		if (counts.size === 0) {
			return [];
		}
		const parts = [...counts].map(([type, count]) => {
			const componentType = typeNames.get(type);
			return count === 1 && componentType !== undefined
				? `1 ${singular(componentType)}`
				: `${count} ${typeLabel(type)}`;
		});
		return [`${VERBS[op]} ${parts.join(", ")}`];
	});
	const title = clauses.join("; ");
	return title.charAt(0).toUpperCase() + title.slice(1);
}
