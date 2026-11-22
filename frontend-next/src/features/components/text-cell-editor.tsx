import {
	type KeyboardEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { usePopupEditGuard } from "@/components/data-grid/editor";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";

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
	onCommit: (value: T) => void;
	// Ctrl/Cmd+Enter: the checked text set into the range the cell is in.
	onCommitRange?: (text: string) => void;
	// Enter on the text the editor opened with; it must change nothing, but has the
	// store retry a write that failed.
	onKeep: () => void;
	close: () => void;
}

// Enter or a click elsewhere keeps a valid edit, and Ctrl/Cmd+Enter sets it into the
// range; Escape, or an edit that does not check when focus leaves, leaves the cell as
// it was.
export function TextCellEditor<T>({
	label,
	initial,
	typed,
	placeholder,
	numeric = false,
	cell,
	check,
	onCommit,
	onCommitRange,
	onKeep,
	close,
}: TextCellEditorProps<T>) {
	const [text, setText] = useState(typed ?? initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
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
		<div style={{ width: cell.width }}>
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
				onKeyDownCapture={(event) => {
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
						close();
						return;
					}
					const checked = check(text);
					if ("error" in checked) {
						setError(checked.error);
						return;
					}
					pending.current.settled = true;
					if (toRange !== undefined) toRange(text);
					else onCommit(checked.value);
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
