import {
	type Draft,
	type DraftRow,
	deletedBy,
	type EntryKey,
	editField,
	type IncomingField,
	renameComponent,
	restoreComponent,
	revertEntry,
	revertField,
} from "../draft/draft";
import { readDraft, updateDraft } from "../draft/store";
import type { ComponentsEditor } from "../editor-context";
import type { CellWrite } from "./bulk-edit";
import type { GridContext } from "./columns";

export function draftEdits({
	project,
	network,
	base,
	type,
	incoming,
	clearRefusal,
	undoable,
}: {
	project: string;
	network: string;
	base: string;
	type: string;
	incoming: readonly IncomingField[];
	clearRefusal: ComponentsEditor["clearRefusal"];
	undoable: ComponentsEditor["undoable"];
}): Pick<GridContext, "edit" | "rename" | "revert" | "reset" | "restore"> & {
	editCells: (writes: readonly CellWrite[]) => void;
} {
	const keyOf = (row: DraftRow): EntryKey => ({ type, name: row.key });
	const update = (change: (draft: Draft) => Draft) =>
		undoable(() => updateDraft(project, network, base, change));
	const change = (
		row: DraftRow,
		field: string | undefined,
		apply: (draft: Draft, key: EntryKey) => Draft,
	) => {
		clearRefusal(type, row.key, field);
		update((draft) => apply(draft, keyOf(row)));
	};
	return {
		editCells: (writes) => {
			if (writes.length === 0) {
				return;
			}
			for (const { row, field } of writes) {
				clearRefusal(type, row.key, field);
			}
			update((draft) =>
				writes.reduce(
					(next, { row, field, value }) =>
						editField(next, keyOf(row), field, value, row.saved),
					draft,
				),
			);
		},
		edit: (row, field, value) =>
			change(row, field, (draft, key) =>
				editField(draft, key, field, value, row.saved),
			),
		rename: (row, name) =>
			change(row, "name", (draft, key) =>
				renameComponent(draft, key, name, row.saved, incoming),
			),
		revert: (row, field) =>
			change(row, field, (draft, key) =>
				revertField(draft, key, field, incoming),
			),
		reset: (row) =>
			change(row, undefined, (draft, key) => revertEntry(draft, key, incoming)),
		restore: (row) => {
			const current = readDraft(project, network);
			const restored =
				(current && deletedBy(current, keyOf(row))) ?? keyOf(row);
			clearRefusal(restored.type, restored.name);
			update((draft) => restoreComponent(draft, keyOf(row)));
		},
	};
}
