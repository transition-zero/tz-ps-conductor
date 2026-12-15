import { useLingui } from "@lingui/react/macro";
import { use } from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { SetCellsContext } from "@/features/components/use-range-writes";
import {
	keptAs,
	parseTyped,
	shownDefault,
	unboundedAsGlyph,
} from "@/features/components/utils";
import { breaksInPaste } from "@/features/constraints/constraint-fields";
import type { DraftRow } from "@/features/drafts/draft";

export function ValueEditor({
	row,
	colId,
	close,
	cell,
	range,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t, i18n } = useLingui();
	const { fields, edit, fieldProblem, type } = useEditScope();
	const setCells = use(SetCellsContext);
	const field = fields.find((each) => each.name === colId);
	if (field === undefined) return null;
	const value = row.body[colId];
	const defaultText = shownDefault(i18n, field);
	const label = field.display_name;
	const component = row.body.name;
	return (
		<TextCellEditor
			label={t`${label} of ${component}`}
			initial={
				value === null || value === undefined
					? ""
					: unboundedAsGlyph(field, String(value))
			}
			typed={typed}
			placeholder={
				defaultText === undefined ? undefined : t`default ${defaultText}`
			}
			numeric={field.value_type === "float" || field.value_type === "int"}
			cell={cell}
			check={(text) => {
				const problem = fieldProblem?.(field.name, text);
				return problem === undefined
					? parseTyped(field, text)
					: { error: problem };
			}}
			pasteProblem={(text) => {
				const name = field.name;
				return breaksInPaste(type, name, text)
					? t`${name} spans several lines`
					: undefined;
			}}
			onCommit={(parsed) => {
				edit(row, field.name, parsed);
				return keptAs(field.name, parsed);
			}}
			onCommitRange={
				range === undefined || setCells === undefined
					? undefined
					: (text) => setCells(range, text)
			}
			onKeep={() => edit(row, field.name, value ?? null)}
			close={close}
		/>
	);
}
