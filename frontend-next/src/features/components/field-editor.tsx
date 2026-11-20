import type { DataGridEditorProps } from "@/components/data-grid";
import { ReferenceEditor } from "@/features/components/reference-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { referenceTargets } from "@/features/components/utils";
import { ValueEditor } from "@/features/components/value-editor";
import type { DraftRow } from "@/features/drafts/draft";

// Chooses when it opens, from the scope the column does not hold: a reference whose
// types the framework lists picks a name, and any other field, such as one whose type
// a sibling field names, takes typed text.
export function FieldEditor(props: DataGridEditorProps<DraftRow>) {
	const { fields, tokens } = useEditScope();
	const field = fields.find((each) => each.name === props.colId);
	return field !== undefined &&
		referenceTargets(field.references, tokens).length > 0 ? (
		<ReferenceEditor {...props} />
	) : (
		<ValueEditor {...props} />
	);
}
