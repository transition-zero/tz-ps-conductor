import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use } from "react";
import type { DraftRow } from "@/features/drafts/draft";

// Takes back one write while it is still the last. `onStale` calls its listener once
// it no longer is, and answers the unsubscribe.
export interface WriteUndo {
	undo: () => void;
	onStale: (listener: () => void) => () => void;
}

// What an editor in the grid writes through. Each write goes to the draft by the
// row's key and the field, never as the row body the grid shows, which holds outputs.
export interface EditScope {
	// The network, component type and base version written to. A scope rebuilt for the
	// same three, as when Results is toggled, keeps it.
	key: string;
	project: string;
	name: string;
	framework: string;
	// The url token of the type the grid shows.
	type: string;
	// component_type -> url token
	tokens: ReadonlyMap<string, string>;
	fields: readonly FieldDescription[];
	edit: (row: DraftRow, field: string, value: unknown) => void;
	revert: (row: DraftRow, field: string) => void;
	// Every write as one draft change, which one Undo takes back. Answers none when
	// the draft did not change.
	editCells: (
		writes: readonly { row: DraftRow; field: string; value: unknown }[],
	) => WriteUndo | undefined;
	// Each cell back to the value the draft recorded before its edit, as one draft
	// change.
	revertCells: (cells: readonly { row: DraftRow; field: string }[]) => void;
	rename: (row: DraftRow, name: string) => void;
	// The names a rename of the row keyed `key` may not take: every other row's name,
	// and the saved name a rename gave up, which stays taken until the save.
	namesInUse: (key: string) => ReadonlySet<string>;
}

export const EditScopeContext = createContext<EditScope | undefined>(undefined);

export function useEditScope(): EditScope {
	const scope = use(EditScopeContext);
	if (scope === undefined) throw new Error("No EditScopeContext");
	return scope;
}
