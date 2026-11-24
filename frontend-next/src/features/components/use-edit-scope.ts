import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use } from "react";
import type { DraftRow } from "@/features/drafts/draft";

export interface EditScope {
	project: string;
	name: string;
	framework: string;
	type: string;
	tokens: ReadonlyMap<string, string>;
	fields: readonly FieldDescription[];
	edit: (row: DraftRow, field: string, value: unknown) => void;
	revert: (row: DraftRow, field: string) => void;
	revertible: (row: DraftRow, field: string) => boolean;
	rename?: (row: DraftRow, name: string) => void;
	namesInUse: (key: string) => ReadonlySet<string>;
	retry: () => void;
}

export const EditScopeContext = createContext<EditScope | undefined>(undefined);

export function useEditScope(): EditScope {
	const scope = use(EditScopeContext);
	if (scope === undefined) throw new Error("No EditScopeContext");
	return scope;
}
