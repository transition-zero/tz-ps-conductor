import { cn } from "cn";
import { type KeyboardEvent, useRef, useState } from "react";

const selectOnMount = (input: HTMLInputElement | null) => input?.select();

function EditableText({
	className,
	value,
	label,
	onCommit,
	disabled,
	"aria-invalid": ariaInvalid,
}: {
	className?: string;
	value: string;
	label: string;
	onCommit: (next: string) => void;
	disabled?: boolean;
	"aria-invalid"?: React.AriaAttributes["aria-invalid"];
}) {
	const [draft, setDraft] = useState<string>();
	const refocus = useRef(false);

	const finish = (save: boolean, returnFocus: boolean) => {
		if (draft === undefined) return;
		refocus.current = returnFocus;
		setDraft(undefined);
		if (save && draft !== value) onCommit(draft);
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Enter" || event.key === "Escape") {
			event.preventDefault();
			finish(event.key === "Enter", true);
		}
	};

	if (draft !== undefined) {
		return (
			<input
				data-slot="editable-text"
				aria-label={label}
				aria-invalid={ariaInvalid}
				ref={selectOnMount}
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={onKeyDown}
				onBlur={() => finish(true, false)}
				className={cn(
					"-mx-1 field-sizing-content max-w-full min-w-24 rounded-md border border-ring bg-card px-1 [font:inherit] ring-3 ring-ring/50 outline-none aria-invalid:border-destructive aria-invalid:ring-destructive/20",
					className,
				)}
			/>
		);
	}

	return (
		<button
			ref={(button) => {
				if (button && refocus.current) {
					refocus.current = false;
					button.focus();
				}
			}}
			type="button"
			data-slot="editable-text"
			disabled={disabled}
			aria-invalid={ariaInvalid}
			onClick={() => setDraft(value)}
			className={cn(
				"-mx-1 max-w-full truncate rounded-md border border-transparent px-1 text-start [font:inherit] outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive",
				className,
			)}
		>
			<span className="sr-only">Edit {label.toLowerCase()}: </span>
			{value}
		</button>
	);
}

export { EditableText };
