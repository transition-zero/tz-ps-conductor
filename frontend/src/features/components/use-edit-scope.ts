import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use } from "react";
import type { SkippedCells } from "@/features/components/utils";
import type { Attributes, Draft, DraftRow } from "@/features/drafts/draft";
import type { AxisFingerprint } from "@/features/drafts/series-draft";
import type { WriteOutcome } from "@/features/drafts/store";
import type { HeldSeries } from "@/features/series/add-with-series";

// A write's outcome, or the names an add found already in use, so it added nothing.
export type AddOutcome = WriteOutcome | { taken: readonly string[] };

export interface ImportLeft {
	rows: readonly DraftRow[];
	names: readonly string[];
}

// Takes back one write while it is still the last. `onStale` calls its listener once
// it no longer is, and answers the unsubscribe.
export interface WriteUndo {
	undo: () => void;
	onStale: (listener: () => void) => () => void;
	// Whether it still takes the write back, which `onStale` hears only of later.
	current: () => boolean;
}

// How many cells a write changed once it settled, and the cells it refused.
export interface CellsSettled {
	count: number;
	refused: SkippedCells[];
}

export interface CellsWritten {
	// None when the draft did not change.
	undo: WriteUndo | undefined;
	// Where a replay over another tab's draft can change fewer cells than were planned;
	// absent where every planned cell is written.
	settled?: Promise<CellsSettled>;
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
	// The version the draft's edits apply to.
	base: string;
	// The url token of the type the grid shows.
	type: string;
	// component_type -> url token
	tokens: ReadonlyMap<string, string>;
	fields: readonly FieldDescription[];
	edit: (row: DraftRow, field: string, value: unknown) => void;
	// A name's Revert is a rename, and does nothing while `rename` is absent.
	revert: (row: DraftRow, field: string) => void;
	// False where a Revert would change nothing, though the cell is changed.
	revertible: (row: DraftRow, field: string) => boolean;
	// Every write as one draft change, which one Undo takes back.
	editCells: (
		writes: readonly { row: DraftRow; field: string; value: unknown }[],
	) => CellsWritten;
	// As `editCells`, then every create, in the same change. Its Undo outlives a draft
	// the change empties, until anything else writes. `stored` hears, once the change is
	// written, the rows of `writes` and the names of `creates` it left out, which may be
	// after this answers; a scope that cannot tell leaves none out.
	importRows: (
		writes: readonly { row: DraftRow; field: string; value: unknown }[],
		creates: readonly (Attributes & { name: string })[],
		stored?: (left: ImportLeft) => void,
	) => WriteUndo | undefined;
	// Each cell back to the value the draft recorded before its edit, as one draft
	// change.
	revertCells: (cells: readonly { row: DraftRow; field: string }[]) => void;
	// Whether a range's Revert puts a name back too, for a type whose names nothing
	// refers to.
	revertsNames?: boolean;
	// Absent while the framework's types are read, which tell what can name the row.
	rename?: (row: DraftRow, name: string) => void;
	// The names a rename of the row keyed `key` may not take: every other row's name,
	// and the saved name a rename gave up, which stays taken until the save.
	namesInUse: (key: string) => ReadonlySet<string>;
	// A typed name as the type stores it, trimmed by its own rule.
	nameOf: (text: string) => string;
	// Why `text` cannot name `own`, or a new row without it, by the type's own rule.
	nameProblem: (text: string, own?: DraftRow) => string | undefined;
	// What two names are compared by: two whose keys match clash.
	nameKey: (text: string) => string;
	// Why the type's own rule refuses `text` for a field, which the shared parse does
	// not hold; none where it takes it.
	fieldProblem?: (field: string, text: string) => string | undefined;
	// Whether the row takes an edit at all; a row the draft deletes never does.
	editable: (row: DraftRow) => boolean;
	// Present where a delete and a restore write at once, with no plan to confirm.
	deleteRows?: (rows: readonly DraftRow[]) => void;
	restoreRow?: (row: DraftRow) => void;
	// Every `color` the type's components hold as `draft` leaves them, else the draft
	// shown, trimmed and lower-cased.
	coloursInUse: (draft?: Draft) => ReadonlySet<string>;
	// Appends a component named `<base> N`, N free, with what `start` gives for that
	// name over the draft the write runs on, as one draft change, and answers its name
	// at once; none when the draft took no create. A `color` from `start` is the one
	// picked for the name, which follows the row's name until someone changes it.
	addRow: (
		base: string,
		start?: (name: string, draft: Draft | undefined) => Attributes,
	) => string | undefined;
	// Every body as a create, in one draft change, or none when a name is in use or
	// repeated where the write lands. Settles a refused write too.
	// With `series`, each one goes to every body in the same draft change, which settles
	// "changed" where the time axis is not `series.axis` or there is none.
	addComponents: (
		bodies: readonly (Attributes & { name: string })[],
		series?: { held: readonly HeldSeries[]; axis: AxisFingerprint | undefined },
	) => Promise<AddOutcome>;
	// The fields and, with `to`, the name as one draft change, which one Undo takes
	// back. "told" when a refused rename already said why in a toast; "dropped" when
	// the draft took the change back before it landed.
	applyEdit: (
		row: DraftRow,
		writes: readonly { field: string; value: unknown }[],
		to?: string,
	) => Promise<"applied" | "told" | "dropped">;
	// Writes again every edit whose write failed, and records no step for Undo.
	retry: () => void;
}

export const EditScopeContext = createContext<EditScope | undefined>(undefined);

export function useEditScope(): EditScope {
	const scope = use(EditScopeContext);
	if (scope === undefined) throw new Error("No EditScopeContext");
	return scope;
}
