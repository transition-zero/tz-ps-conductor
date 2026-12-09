import { useLingui } from "@lingui/react/macro";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import type { DraftRow } from "@/features/drafts/draft";

export function NameEditor({
	row,
	close,
	cell,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { rename, nameOf, nameProblem, retry } = useEditScope();
	const own = row.body.name;
	return (
		<TextCellEditor<string>
			label={t`Name`}
			initial={own}
			typed={typed}
			cell={cell}
			check={(text) => {
				const name = nameOf(text);
				const error = nameProblem(name, row);
				return error === undefined ? { value: name } : { error };
			}}
			onCommit={(name) => {
				if (name === own) {
					retry();
					return undefined;
				}
				if (rename === undefined) return undefined;
				rename(row, name);
				return { landed: (each) => each.body.name === name, rowId: name };
			}}
			rekeys={(name) => row.status === "created" && name !== row.key}
			onKeep={retry}
			close={close}
		/>
	);
}
