import { useLingui } from "@lingui/react/macro";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { useEditScope } from "@/features/components/use-edit-scope";
import { nameProblem } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";

export function NameEditor({
	row,
	close,
	cell,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { rename, namesInUse, retry } = useEditScope();
	const own = row.body.name;
	return (
		<TextCellEditor<string>
			label={t`Name`}
			initial={own}
			typed={typed}
			cell={cell}
			check={(text) => {
				const error = nameProblem(text, own, namesInUse(row.key));
				return error === undefined ? { value: text.trim() } : { error };
			}}
			onCommit={(name) => {
				if (name === own) retry();
				else rename?.(row, name);
			}}
			onKeep={retry}
			close={close}
		/>
	);
}
