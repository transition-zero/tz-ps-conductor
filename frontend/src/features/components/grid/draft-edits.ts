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
import type { GridContext } from "./columns";

export function draftEdits({
	project,
	network,
	base,
	type,
	incoming,
	clearRefusal,
}: {
	project: string;
	network: string;
	base: string;
	type: string;
	incoming: readonly IncomingField[];
	clearRefusal: ComponentsEditor["clearRefusal"];
}): Pick<GridContext, "edit" | "rename" | "revert" | "reset" | "restore"> & {
	editMany: (
		rows: readonly DraftRow[],
		field: string,
		values: ReadonlyMap<string, unknown>,
	) => void;
} {
	const keyOf = (row: DraftRow): EntryKey => ({ type, name: row.key });
	const change = (
		row: DraftRow,
		field: string | undefined,
		apply: (draft: Draft, key: EntryKey) => Draft,
	) => {
		clearRefusal(type, row.key, field);
		updateDraft(project, network, base, (draft) => apply(draft, keyOf(row)));
	};
	return {
		editMany: (rows, field, values) => {
			const written = rows.filter((row) => values.has(row.key));
			for (const row of written) {
				clearRefusal(type, row.key, field);
			}
			updateDraft(project, network, base, (draft) =>
				written.reduce(
					(next, row) =>
						editField(next, keyOf(row), field, values.get(row.key), row.saved),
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
			updateDraft(project, network, base, (draft) =>
				restoreComponent(draft, keyOf(row)),
			);
		},
	};
}
