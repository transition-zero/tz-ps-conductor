import { type FlowItem, listShownLines } from "./flow-layout";

export interface ExpandedIds {
	ids: ReadonlySet<string>;
	onToggle: (id: string) => void;
}

// Gives each box and group that has lines or a reason its expansion, so it can show them in full.
export function withExpansion(
	items: readonly FlowItem[],
	expanded: ExpandedIds,
): FlowItem[] {
	return items.map((item) => expandItem(item, expanded));
}

export function toggleId(
	ids: ReadonlySet<string>,
	id: string,
): ReadonlySet<string> {
	const next = new Set(ids);
	if (!next.delete(id)) {
		next.add(id);
	}
	return next;
}

function expandItem(item: FlowItem, expanded: ExpandedIds): FlowItem {
	if (item.kind === "note") {
		return item;
	}
	const expansion = listShownLines(item).length > 0 && {
		expansion: {
			isExpanded: expanded.ids.has(item.id),
			onToggle: () => expanded.onToggle(item.id),
		},
	};
	if (item.kind === "box") {
		return { ...item, ...expansion };
	}
	const columns = item.columns.map((column) => withExpansion(column, expanded));
	return { ...item, ...expansion, columns };
}
