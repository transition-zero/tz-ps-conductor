import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { createContext, useContext } from "react";
import type { GridContext, ViewContext } from "./columns";

// What a component grid's cells and editors read by their column id, so that each is a
// module-level component and a rebuild of the columns refreshes a cell rather than
// remounting it. A grid from `componentColumns` renders inside it.
export interface GridScope {
	fields: readonly FieldDescription[];
	context: ViewContext | GridContext;
}

export const GridScopeContext = createContext<GridScope | undefined>(undefined);

export const isEditing = (
	context: ViewContext | GridContext,
): context is GridContext => "edit" in context;

export function useGridScope(): GridScope {
	const scope = useContext(GridScopeContext);
	if (scope === undefined) {
		throw new Error("A component grid renders inside a GridScopeContext.");
	}
	return scope;
}

export function useEditScope(colId: string) {
	const { fields, context } = useGridScope();
	if (!isEditing(context)) {
		throw new Error("A component grid's editor needs an editing context.");
	}
	const field = fields.find((candidate) => candidate.name === colId);
	return { fields, context, field };
}
