import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use } from "react";
import type { DraftRow } from "@/features/drafts/draft";

// What an editor in the grid writes through. Each write goes to the draft by the
// row's key and the field, never as the row body the grid shows, which holds outputs.
export interface EditScope {
	project: string;
	name: string;
	// component_type -> url token
	tokens: ReadonlyMap<string, string>;
	fields: readonly FieldDescription[];
	edit: (row: DraftRow, field: string, value: unknown) => void;
	revert: (row: DraftRow, field: string) => void;
	// Every write as one draft change, which one Undo takes back. Answers an undo that
	// takes back this change only while it is still the last, or none when the draft
	// did not change.
	editCells: (
		writes: readonly { row: DraftRow; field: string; value: unknown }[],
	) => (() => void) | undefined;
}

export const EditScopeContext = createContext<EditScope | undefined>(undefined);

export function useEditScope(): EditScope {
	const scope = use(EditScopeContext);
	if (scope === undefined) throw new Error("No EditScopeContext");
	return scope;
}
