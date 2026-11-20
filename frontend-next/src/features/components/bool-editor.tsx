import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef, useState } from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { useEditScope } from "@/features/components/use-edit-scope";
import type { DraftRow } from "@/features/drafts/draft";
import { EraserIcon } from "@/ui/icons";
import { Switch } from "@/ui/switch";

// Each flip is an edit of its own; Enter closes the editor rather than flipping.
export function BoolEditor({
	row,
	colId,
	close,
	cell,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { fields, edit } = useEditScope();
	const field = fields.find((each) => each.name === colId);
	const own = row.body[colId];
	const [value, setValue] = useState(typeof own === "boolean" ? own : null);
	const control = useRef<HTMLElement>(null);

	useLayoutEffect(() => {
		control.current?.focus();
	}, []);

	if (field === undefined) return null;
	const set = (next: boolean | null) => {
		setValue(next);
		edit(row, field.name, next);
	};
	const label = field.display_name;
	const component = row.key;

	return (
		<div
			style={{ width: cell.width, height: Math.max(cell.height, 32) }}
			className="flex items-center gap-1.5 bg-background px-2"
			onKeyDownCapture={(event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				event.stopPropagation();
				close();
			}}
		>
			<Switch
				ref={control}
				aria-label={t`${label} of ${component}`}
				checked={value ?? field.default === true}
				onCheckedChange={set}
			/>
			{value !== null && field.required !== true && (
				<button
					type="button"
					aria-label={t`Reset to default`}
					title={t`Reset to default`}
					onClick={() => set(null)}
					className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					<EraserIcon className="size-3.5" />
				</button>
			)}
		</div>
	);
}
