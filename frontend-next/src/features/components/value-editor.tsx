import { useLingui } from "@lingui/react/macro";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { useEditScope } from "@/features/components/use-edit-scope";
import { SetCellsContext } from "@/features/components/use-range-writes";
import { parseValue } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";

const asText = (value: unknown) =>
	value === null || value === undefined ? "" : String(value);

// Enter or a click elsewhere keeps a valid edit, and Ctrl/Cmd+Enter sets it into the
// range; Escape, or an edit that does not parse when focus leaves, leaves the cell as
// it was.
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
	const initial = asText(row.body[colId]);
	const [text, setText] = useState(typed ?? initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	// Read on unmount, which a click elsewhere causes without a blur.
	const pending = useRef({ text: typed ?? initial, settled: false });
	const latest = useRef({ field, edit, row });
	latest.current = { field, edit, row };

	useLayoutEffect(() => {
		const element = input.current;
		if (element === null) return;
		element.focus();
		if (typed === undefined) element.select();
		else element.setSelectionRange(typed.length, typed.length);
	}, [typed]);

	useEffect(
		() => () => {
			const { text, settled } = pending.current;
			const { field, edit, row } = latest.current;
			if (settled || text === initial || field === undefined) return;
			const checked = parseValue(field, text);
			if ("value" in checked) edit(row, field.name, checked.value);
		},
		[initial],
	);

	if (field === undefined) return null;
	const numeric = field.value_type === "float" || field.value_type === "int";
	const fallback = field.default;
	const placeholder =
		fallback === null || fallback === "" || fallback === "NaN"
			? undefined
			: t`default ${String(fallback)}`;

	return (
		<div style={{ width: cell.width }}>
			<Input
				ref={input}
				value={text}
				placeholder={placeholder}
				aria-label={field.display_name}
				aria-invalid={error !== undefined}
				style={{ height: Math.max(cell.height, 32) }}
				className={cn(
					"rounded-none bg-background shadow-none dark:bg-background",
					numeric && "text-end tabular-nums",
				)}
				onChange={(event) => {
					setText(event.target.value);
					pending.current.text = event.target.value;
					setError(undefined);
				}}
				onKeyDownCapture={(event) => {
					if (event.key === "Escape") pending.current.settled = true;
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					// AG Grid's popup wrapper ends the edit on any Enter that reaches it.
					if (event.nativeEvent.isComposing) {
						event.stopPropagation();
						return;
					}
					event.preventDefault();
					const checked = parseValue(field, text);
					if ("error" in checked) {
						setError(checked.error);
						event.stopPropagation();
						return;
					}
					pending.current.settled = true;
					if (
						(event.ctrlKey || event.metaKey) &&
						range !== undefined &&
						setCells !== undefined
					) {
						setCells(range, text);
					} else {
						edit(row, field.name, checked.value);
					}
					close();
				}}
			/>
			{error !== undefined && (
				<p
					role="alert"
					className="mt-1 w-max max-w-64 rounded-md border border-destructive/30 bg-popover px-2 py-1 text-xs text-destructive shadow-md"
				>
					{error}
				</p>
			)}
		</div>
	);
}
