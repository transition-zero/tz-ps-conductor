import { useLingui } from "@lingui/react/macro";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { parseValue, shownDefault } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";

export function ValueEditor({
	row,
	colId,
	close,
	cell,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t, i18n } = useLingui();
	const { fields, edit } = useEditScope();
	const field = fields.find((each) => each.name === colId);
	if (field === undefined) return null;
	const value = row.body[colId];
	const shown = shownDefault(i18n, field);
	const label = field.display_name;
	const component = row.key;
	return (
		<TextCellEditor
			label={t`${label} of ${component}`}
			initial={value === null || value === undefined ? "" : String(value)}
			typed={typed}
			placeholder={shown === undefined ? undefined : t`default ${shown}`}
			numeric={field.value_type === "float" || field.value_type === "int"}
			cell={cell}
			check={(text) => parseValue(field, text)}
			onCommit={(parsed) => edit(row, field.name, parsed)}
			onKeep={() => edit(row, field.name, value ?? null)}
			close={close}
		/>
	);
}
