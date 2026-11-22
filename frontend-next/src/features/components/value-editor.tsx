import { useLingui } from "@lingui/react/macro";
import {
	type KeyboardEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { useEditScope } from "@/features/components/use-edit-scope";
import { parseValue, shownDefault } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";

const GESTURE = ["pointerdown", "mousedown", "click"] as const;

// Safari reports a composing IME's key by keyCode 229 alone.
const composing = (event: KeyboardEvent<HTMLInputElement>) =>
	event.nativeEvent.isComposing || event.keyCode === 229;

const asText = (value: unknown) =>
	value === null || value === undefined ? "" : String(value);

// Enter or a click elsewhere keeps a valid edit; Escape leaves the cell as it was. A
// click elsewhere with text that does not parse is swallowed, so the editor stays open
// with the reason.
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
	const initial = asText(row.body[colId]);
	const [text, setText] = useState(typed ?? initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	const wrapper = useRef<HTMLDivElement>(null);
	// Read on unmount, which a click elsewhere causes without a blur.
	const pending = useRef({ text: typed ?? initial, settled: false });
	const latest = useRef({ field, edit, row });
	useLayoutEffect(() => {
		latest.current = { field, edit, row };
	}, [field, edit, row]);

	useLayoutEffect(() => {
		const element = input.current;
		if (element === null) return;
		element.focus();
		if (typed === undefined) element.select();
		else element.setSelectionRange(typed.length, typed.length);
	}, [typed]);

	// Capture on the window, ahead of the grid, which ends a popup edit on a press or
	// click outside it and offers no way to refuse.
	useEffect(() => {
		const refuse = (event: Event) => {
			const { text, settled } = pending.current;
			const { field } = latest.current;
			if (
				settled ||
				text === initial ||
				field === undefined ||
				!(event.target instanceof Node) ||
				wrapper.current?.contains(event.target) !== false
			) {
				return;
			}
			const checked = parseValue(field, text);
			if (!("error" in checked)) return;
			event.preventDefault();
			event.stopPropagation();
			setError(checked.error);
			input.current?.focus();
		};
		for (const type of GESTURE) window.addEventListener(type, refuse, true);
		return () => {
			for (const type of GESTURE)
				window.removeEventListener(type, refuse, true);
		};
	}, [initial]);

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
	const shown = shownDefault(i18n, field);
	const placeholder = shown === undefined ? undefined : t`default ${shown}`;
	const label = field.display_name;
	const component = row.key;

	return (
		<div ref={wrapper} style={{ width: cell.width }}>
			<Input
				ref={input}
				value={text}
				placeholder={placeholder}
				aria-label={t`${label} of ${component}`}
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
					if (event.key !== "Escape") return;
					// The grid's popup closes on an Escape that reaches the document.
					if (composing(event)) event.stopPropagation();
					else pending.current.settled = true;
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || composing(event)) return;
					event.preventDefault();
					// Unchanged text writes back what the cell holds, which changes nothing but
					// has the store retry a write that failed.
					if (text === initial) {
						pending.current.settled = true;
						edit(row, field.name, row.body[colId] ?? null);
						close();
						return;
					}
					const checked = parseValue(field, text);
					if ("error" in checked) {
						setError(checked.error);
						return;
					}
					pending.current.settled = true;
					edit(row, field.name, checked.value);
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
