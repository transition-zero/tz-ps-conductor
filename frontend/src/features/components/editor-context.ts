import { createContext, useContext } from "react";
import type { BatchRefusal } from "./draft/batch-problem";

export interface CellTarget {
	type: string;
	key: string;
	field: string;
}

// What a refused save left for the grids to show, and the draft's Undo history, held by
// the components layout so that they outlive the dialog and a move between types.
export interface ComponentsEditor {
	refusals: readonly BatchRefusal[];
	// Without a field, clears every refusal of the entry.
	clearRefusal: (type: string, key: string, field?: string) => void;
	focus: CellTarget | undefined;
	canUndo: boolean;
	undoable: (change: () => void) => void;
	undo: () => void;
}

const NOTHING: ComponentsEditor = {
	refusals: [],
	clearRefusal: () => {},
	focus: undefined,
	canUndo: false,
	undoable: (change) => change(),
	undo: () => {},
};

export const ComponentsEditorContext = createContext(NOTHING);

export function useComponentsEditor(): ComponentsEditor {
	return useContext(ComponentsEditorContext);
}

// An entry's refusal with no field is shown on its Name cell.
export function refusalAt(
	refusals: readonly BatchRefusal[],
	type: string,
	key: string,
	field: string,
): BatchRefusal | undefined {
	return refusals.find(
		(refusal) =>
			refusal.entry.type === type &&
			refusal.entry.name === key &&
			(refusal.field ?? "name") === field,
	);
}
