import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { ColumnItem } from "@/features/workflows/layout";
import {
	buildStepKey,
	choosePass,
	enterCall,
	enterPass,
	listLoopPasses,
	type PassPlace,
	TOP,
} from "@/features/workflows/statuses";

/**
 * Where a node sits in the run the canvas shows: the pass each loop around it shows,
 * and so its step key.
 * @example findPassPlace(column, "solve", nodes, {}) // { place: { passes: [5], prefix: "raise-loop/5/" }, key: "raise-loop/5/solve" }
 */
export function findPassPlace(
	items: readonly ColumnItem[],
	id: string,
	nodes: WorkflowRunNodes | undefined,
	picked: Readonly<Record<string, number>>,
	place: PassPlace = TOP,
	// The key of the use selected, where a function's step shows under more than one call.
	within?: string,
): { item: ColumnItem; place: PassPlace; key: string } | undefined {
	for (const item of items) {
		if (item.id === id) return { item, place, key: buildStepKey(place, id) };
		if (item.kind === "step") {
			if (item.body === undefined) continue;
			if (within !== undefined && !within.split("/").includes(item.id))
				continue;
			const found = findPassPlace(
				item.body.items,
				id,
				nodes,
				picked,
				enterCall(place, item.id),
				within,
			);
			if (found !== undefined) return found;
			continue;
		}
		let inner = place;
		if (item.kind !== "condition") {
			const loopKey = buildStepKey(place, item.id);
			const pass = choosePass(listLoopPasses(nodes, loopKey), picked[loopKey]);
			inner = enterPass(place, item.id, pass);
		}
		for (const block of item.blocks) {
			const found = findPassPlace(
				block.items,
				id,
				nodes,
				picked,
				inner,
				within,
			);
			if (found !== undefined) return found;
		}
	}
	return undefined;
}
