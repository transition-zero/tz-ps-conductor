import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef } from "react";
import { type DataGridEditorProps, enterMove } from "@/components/data-grid";
import { useEditScope } from "@/features/components/use-edit-scope";
import { useCurrentRow } from "@/features/components/use-live-row";
import { resetLabel } from "@/features/components/utils";
import { type DraftRow, findEntry } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { Checkbox } from "@/ui/checkbox";
import { EraserIcon } from "@/ui/icons";

// Each flip is an edit of its own; Enter on the box closes the editor and moves as
// `enterMove` says rather than flipping. The value is the draft's, not the row's, which
// the grid hands over once.
export function BoolEditor({
	row: opened,
	colId,
	close,
	cell,
}: DataGridEditorProps<DraftRow>) {
	const row = useCurrentRow(opened);
	const { t, i18n } = useLingui();
	const { project, name, type, fields, edit } = useEditScope();
	const draft = useDraft(project, name);
	const field = fields.find((each) => each.name === colId);
	const entry =
		draft === undefined ? undefined : findEntry(draft, { type, name: row.key });
	const own =
		entry?.op === "create"
			? entry.body[colId]
			: entry?.op === "update" && colId in entry.patch
				? entry.patch[colId]
				: row.saved?.[colId];
	const value = typeof own === "boolean" ? own : null;
	const control = useRef<HTMLElement>(null);
	const reset = useRef<HTMLButtonElement>(null);

	useLayoutEffect(() => {
		control.current?.focus();
	}, []);

	if (field === undefined) return null;
	const set = (next: boolean | null) => edit(row, field.name, next);
	// The button leaves once the value is the default, and focus would leave the editor.
	const resetToDefault = () => {
		control.current?.focus();
		set(null);
	};
	const label = field.display_name;
	const component = row.key;
	const resetText = resetLabel(i18n, field);

	return (
		<div
			style={{ width: cell.width, height: Math.max(cell.height, 32) }}
			className="flex items-center gap-1.5 bg-background px-2"
			// Capture, ahead of the grid, which would end the edit on Enter and move to
			// the next cell on Tab.
			onKeyDownCapture={(event) => {
				const onReset = event.target === reset.current;
				const inside =
					event.key === "Tab" &&
					reset.current !== null &&
					event.shiftKey === onReset;
				if (event.key !== "Enter" && !inside) return;
				event.preventDefault();
				event.stopPropagation();
				if (inside) (onReset ? control.current : reset.current)?.focus();
				else if (onReset) resetToDefault();
				else close(enterMove(event));
			}}
		>
			<Checkbox
				ref={control}
				aria-label={t`${label} of ${component}`}
				checked={value ?? field.default === true}
				onCheckedChange={set}
			/>
			{value !== null && field.required !== true && (
				<button
					ref={reset}
					type="button"
					aria-label={resetText}
					title={resetText}
					onClick={resetToDefault}
					className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					<EraserIcon className="size-3.5" />
				</button>
			)}
		</div>
	);
}
