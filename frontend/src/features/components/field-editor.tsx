import type { DataGridEditorProps } from "@/components/data-grid";
import { ReferenceEditor } from "@/features/components/reference-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { useLiveRow } from "@/features/components/use-live-row";
import { referenceTargets } from "@/features/components/utils";
import { ValueEditor } from "@/features/components/value-editor";
import type { DraftRow } from "@/features/drafts/draft";

// Chosen as it opens, so the grid's columns need not read the scope's types: a
// reference with no type to list, such as one whose type another field names, is typed.
export function FieldEditor(props: DataGridEditorProps<DraftRow>) {
	const { fields, tokens } = useEditScope();
	const live = { ...props, row: useLiveRow(props.row, props.colId) };
	const field = fields.find((each) => each.name === props.colId);
	const picks =
		field !== undefined &&
		(field.allowed_values != null ||
			referenceTargets(field.references, tokens).length > 0);
	return picks ? <ReferenceEditor {...live} /> : <ValueEditor {...live} />;
}
