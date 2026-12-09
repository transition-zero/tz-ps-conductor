import {
	type KeyboardEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type EditorMove,
	enterMove,
	type KeptEdit,
	type TabMove,
} from "@/components/data-grid";
import { usePopupEditGuard } from "@/components/data-grid/editor";
import type { DraftRow } from "@/features/drafts/draft";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";

const GESTURE = ["pointerdown", "mousedown", "click"] as const;

// Safari reports a composing IME's key by keyCode 229 alone.
const composing = (event: KeyboardEvent<HTMLInputElement>) =>
	event.nativeEvent.isComposing || event.keyCode === 229;

export interface TextCellEditorProps<T> {
	label: string;
	initial: string;
	// The character typed over the cell to open it, which replaces its value.
	typed?: string;
	placeholder?: string;
	numeric?: boolean;
	cell: { width: number; height: number };
	check: (text: string) => { value: T } | { error: string };
	// Why a paste of `text` is refused, which the input would otherwise take with its
	// line breaks removed.
	pasteProblem?: (text: string) => string | undefined;
	// Answers how the grid tells the edit has landed, when it changes the row.
	onCommit: (value: T) => KeptEdit<DraftRow> | undefined;
	// Ctrl/Cmd+Enter: the text set into the range the cell is in, each cell of which
	// checks it for itself, so text this cell's `check` refuses can still reach others.
	onCommitRange?: (text: string) => void;
	// Enter on the text the editor opened with; it must change nothing, but has the
	// store retry a write that failed.
	onKeep: () => void;
	// Whether keeping the value gives the row a new ID.
	rekeys?: (value: T) => boolean;
	close: (move?: EditorMove | TabMove, kept?: KeptEdit<DraftRow>) => void;
}

// Enter, Tab or a click elsewhere keeps a valid edit, Enter then moving as `enterMove`
// says, and Ctrl/Cmd+Enter sets it into the range; Escape leaves the cell as it was.
// Tab or a click elsewhere with text that does not check is swallowed, so the editor
// stays open with the reason.
export function TextCellEditor<T>({
	label,
	initial,
	typed,
	placeholder,
	numeric = false,
	cell,
	check,
	pasteProblem,
	onCommit,
	onCommitRange,
	onKeep,
	rekeys,
	close,
}: TextCellEditorProps<T>) {
	const [text, setText] = useState(typed ?? initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	const wrapper = useRef<HTMLDivElement>(null);
	// Read on unmount, which a click elsewhere causes without a blur.
	const pending = useRef({ text: typed ?? initial, settled: false });
	const latest = useRef({ check, onCommit });
	useLayoutEffect(() => {
		latest.current = { check, onCommit };
	}, [check, onCommit]);

	usePopupEditGuard(() => {
		const { text } = pending.current;
		if (text === initial) return true;
		const checked = check(text);
		if ("error" in checked) {
			setError(checked.error);
			return false;
		}
		return true;
	});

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
			if (
				settled ||
				text === initial ||
				!(event.target instanceof Node) ||
				wrapper.current?.contains(event.target) !== false
			) {
				return;
			}
			const checked = latest.current.check(text);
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
			if (settled || text === initial) return;
			const checked = latest.current.check(text);
			if ("value" in checked) latest.current.onCommit(checked.value);
		},
		[initial],
	);

	return (
		<div ref={wrapper} style={{ width: cell.width }}>
			<Input
				ref={input}
				value={text}
				placeholder={placeholder}
				aria-label={label}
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
				onPaste={(event) => {
					const problem = pasteProblem?.(
						event.clipboardData.getData("text/plain"),
					);
					if (problem === undefined) return;
					event.preventDefault();
					setError(problem);
				}}
				onKeyDownCapture={(event) => {
					if (event.key === "Tab") {
						// Capture, ahead of the grid, which would end the edit and move on.
						if (composing(event) || text === initial) return;
						const checked = check(text);
						if ("error" in checked) {
							event.preventDefault();
							event.stopPropagation();
							setError(checked.error);
							return;
						}
						if (rekeys?.(checked.value) !== true) return;
						event.preventDefault();
						event.stopPropagation();
						pending.current.settled = true;
						close(
							event.shiftKey ? "previous" : "next",
							onCommit(checked.value),
						);
						return;
					}
					if (event.key !== "Escape") return;
					// The grid's popup closes on an Escape that reaches the document.
					if (composing(event)) event.stopPropagation();
					else pending.current.settled = true;
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || composing(event)) return;
					event.preventDefault();
					const toRange =
						event.ctrlKey || event.metaKey ? onCommitRange : undefined;
					if (text === initial && toRange === undefined) {
						pending.current.settled = true;
						onKeep();
						close(enterMove(event));
						return;
					}
					if (toRange !== undefined) {
						pending.current.settled = true;
						if (text === initial) onKeep();
						toRange(text);
						close();
						return;
					}
					const checked = check(text);
					if ("error" in checked) {
						setError(checked.error);
						return;
					}
					pending.current.settled = true;
					close(enterMove(event), onCommit(checked.value));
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
