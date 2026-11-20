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
	const { rename, namesInUse } = useEditScope();
	const own = row.body.name;
	const inUse = namesInUse(row.key);
	return (
		<TextCellEditor
			label={t`Name`}
			initial={own}
			typed={typed}
			cell={cell}
			check={(text) => {
				const name = text.trim();
				if (name === "") return { error: t`A name is required.` };
				if (name === "." || name === "..")
					return { error: t`A component cannot be named ${name}.` };
				if (name !== own && inUse.has(name))
					return { error: t`${name} is already in use.` };
				return { value: name };
			}}
			onCommit={(name) => rename(row, String(name))}
			close={close}
		/>
	);
}
