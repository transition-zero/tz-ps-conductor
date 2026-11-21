import { useLingui } from "@lingui/react/macro";
import { use } from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { SetCellsContext } from "@/features/components/use-range-writes";
import { parseValue } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";

export function ValueEditor({
	row,
	colId,
	close,
	cell,
	range,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { fields, edit } = useEditScope();
	const setCells = use(SetCellsContext);
	const field = fields.find((each) => each.name === colId);
	if (field === undefined) return null;
	const value = row.body[colId];
	const fallback = field.default;
	const shownDefault = String(fallback);
	return (
		<TextCellEditor
			label={field.display_name}
			initial={value === null || value === undefined ? "" : String(value)}
			typed={typed}
			placeholder={
				fallback === null || fallback === "" || fallback === "NaN"
					? undefined
					: t`default ${shownDefault}`
			}
			numeric={field.value_type === "float" || field.value_type === "int"}
			cell={cell}
			check={(text) => parseValue(field, text)}
			onCommit={(parsed) => edit(row, field.name, parsed)}
			onCommitRange={
				range === undefined || setCells === undefined
					? undefined
					: (text) => setCells(range, text)
			}
			close={close}
		/>
	);
}
