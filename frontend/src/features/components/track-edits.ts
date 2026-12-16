import type {
	EditScope,
	ImportLeft,
} from "@/features/components/use-edit-scope";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import type { DraftRow } from "@/features/drafts/draft";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";

// Long enough to gather a burst of typing, ticking or undoing into one event, since
// Userpilot drops an event whose name is still waiting to be sent.
const SETTLE_MS = 1000;

const SUMMED = {
	components_added: "count",
	components_edited: "cells",
	components_removed: "count",
	custom_constraints_added: "count",
	custom_constraints_edited: "cells",
	custom_constraints_removed: "count",
	edit_undone: "count",
} as const;

type Summed = keyof typeof SUMMED;
type Properties = Record<string, string | number>;

const pending = new Map<
	Summed,
	{
		same: string;
		properties: Properties;
		timer: ReturnType<typeof setTimeout>;
	}
>();

const send = track as (event: Summed, properties: Properties) => void;

export function forgetSummed() {
	for (const { timer } of pending.values()) clearTimeout(timer);
	pending.clear();
}

function flush(event: Summed) {
	const held = pending.get(event);
	if (held === undefined) return;
	clearTimeout(held.timer);
	pending.delete(event);
	send(event, held.properties);
}

/** Sends `event` once a burst of it has settled, its count summed over the burst. One
 * with other properties sends the burst before it at once. */
export function trackSummed<E extends Summed>(
	event: E,
	properties: UsageEvents[E],
) {
	if (window.userpilot?.initialized !== 1) return;
	const counted = SUMMED[event];
	const given = properties as unknown as Properties;
	const { [counted]: count, ...rest } = given;
	if (typeof count !== "number" || count <= 0) return;
	const same = JSON.stringify(Object.entries(rest).sort());
	const held = pending.get(event);
	let summed = given;
	if (held?.same === same) {
		clearTimeout(held.timer);
		summed = { ...given, [counted]: Number(held.properties[counted]) + count };
	} else flush(event);
	pending.set(event, {
		same,
		properties: summed,
		timer: setTimeout(() => flush(event), SETTLE_MS),
	});
}

export type EditGrid = UsageEvents["components_added"]["grid"];
type AddVia = UsageEvents["components_added"]["via"];
export type AddFrom = NonNullable<UsageEvents["components_added"]["from"]>;
type EditVia = UsageEvents["components_edited"]["via"];
/** `type` is the url token of the type the rows are of. */
export function trackCellsEdited(
	type: string,
	via: EditVia,
	cells: number,
	grid?: EditGrid,
) {
	if (type === CUSTOM_CONSTRAINTS) {
		trackSummed("custom_constraints_edited", { cells });
		return;
	}
	trackSummed("components_edited", {
		via,
		...(grid !== undefined && { grid }),
		component_type: type,
		cells,
	});
}

export function trackAdded(
	type: string,
	via: AddVia,
	count: number,
	grid: EditGrid,
	from?: AddFrom,
) {
	if (type === CUSTOM_CONSTRAINTS) {
		trackSummed("custom_constraints_added", { via, count });
		return;
	}
	trackSummed("components_added", {
		via,
		grid,
		...(from !== undefined && { from }),
		component_type: type,
		count,
	});
}

export function trackRenamed(type: string, grid?: EditGrid) {
	if (type === CUSTOM_CONSTRAINTS) {
		track("custom_constraints_renamed");
		return;
	}
	track("components_renamed", {
		component_type: type,
		...(grid !== undefined && { grid }),
	});
}

export function trackUndone(via: UsageEvents["edit_undone"]["via"], count = 1) {
	trackSummed("edit_undone", { via, count });
}

/** Counts each cell a grid's editor changes, each cell's Revert and each rename. */
export function trackingCells(scope: EditScope, grid: EditGrid): EditScope {
	const { edit, revert, rename } = scope;
	return {
		...scope,
		edit: (row, field, value) => {
			edit(row, field, value);
			if (!Object.is(row.body[field] ?? null, value ?? null))
				trackCellsEdited(scope.type, "grid_cell", 1, grid);
		},
		revert: (row, field) => {
			revert(row, field);
			trackUndone("revert_cells");
		},
		...(rename !== undefined && {
			rename: (row, name) => {
				rename(row, name);
				trackRenamed(scope.type, grid);
			},
		}),
	};
}

/** Counts each Apply that lands, its cells and any rename. */
export function trackingApplied(
	scope: EditScope,
	via: "panel" | "inspector",
): EditScope {
	const { applyEdit } = scope;
	return {
		...scope,
		applyEdit: async (row, writes, to) => {
			const outcome = await applyEdit(row, writes, to);
			if (outcome !== "applied") return outcome;
			// The Inspector opens only on the Map page, the side panel only on Components.
			const grid = via === "inspector" ? "map_table" : "components";
			trackCellsEdited(scope.type, via, writes.length, grid);
			if (to !== undefined) trackRenamed(scope.type, grid);
			return outcome;
		},
	};
}

export function trackTypeOpened(
	type: string,
	advanced: boolean,
	via: UsageEvents["component_type_opened"]["via"],
) {
	track("component_type_opened", {
		component_type: type,
		advanced: advanced ? "yes" : "no",
		via,
	});
}

/** What an import's write took, once it is stored: `left` is what it left out. */
export function trackImported(
	type: string,
	writes: readonly { row: DraftRow }[],
	creates: readonly { name: string }[],
	left: ImportLeft,
) {
	const edited = writes.filter(({ row }) => !left.rows.includes(row));
	const added = creates.filter(({ name }) => !left.names.includes(name));
	trackCellsEdited(type, "csv_import", edited.length, "components");
	trackAdded(type, "csv_import", added.length, "components");
}

export function trackRemoved(type: string, count: number) {
	if (type === CUSTOM_CONSTRAINTS)
		trackSummed("custom_constraints_removed", { count });
	else trackSummed("components_removed", { component_type: type, count });
}
