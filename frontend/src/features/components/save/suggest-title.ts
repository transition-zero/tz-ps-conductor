import { type Draft, typeCounts } from "../draft/draft";
import { singular } from "../type-label";

// A url token is already the plural, `storage_units` -> `storage units`.
export function suggestTitle(
	draft: Draft,
	componentTypes: ReadonlyMap<string, string>,
): string {
	const parts = [...typeCounts(draft)].map(([type, count]) => {
		const componentType = componentTypes.get(type);
		return count === 1 && componentType !== undefined
			? `1 ${singular(componentType)}`
			: `${count} ${type.replaceAll("_", " ")}`;
	});
	return `Edit ${parts.join(", ")}`;
}
