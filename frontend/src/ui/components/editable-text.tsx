// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. Edit-in-place
// text, which the registry does not offer. `shadcn add` never touches it.
import { PencilSimpleIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { type KeyboardEvent, useRef, useState } from "react";

export interface EditableTextProps {
	value: string;
	label: string;
	placeholder?: string;
	/**
	 * Resolves only once `value` reflects the save. A rejection shows `value` again;
	 * reporting the refusal is the caller's job.
	 */
	commit: (next: string) => Promise<unknown>;
	/** Runs once when an edit opens, before the draft is taken from `value`. */
	onStart?: () => void;
	className?: string;
}

const focusOnMount = (input: HTMLInputElement | null) => input?.focus();

export function EditableText({
	value,
	label,
	placeholder,
	commit,
	onStart,
	className,
}: EditableTextProps) {
	const [draft, setDraft] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState<string | undefined>(undefined);
	// Enter and Escape unmount the input, and a browser may fire blur on removal;
	// the ref stops that blur from saving a second time or saving a cancelled edit.
	const editing = useRef(false);

	const start = () => {
		editing.current = true;
		onStart?.();
		setDraft(value);
	};

	const finish = async (save: boolean) => {
		if (!editing.current) {
			return;
		}
		editing.current = false;
		const next = draft ?? value;
		setDraft(undefined);
		if (!save || next === value) {
			return;
		}
		setSaving(next);
		try {
			await commit(next);
		} catch {
		} finally {
			setSaving(undefined);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			void finish(true);
		} else if (event.key === "Escape") {
			event.preventDefault();
			void finish(false);
		}
	};

	if (draft !== undefined) {
		return (
			<input
				aria-label={label}
				ref={focusOnMount}
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
				onBlur={() => void finish(true)}
				onKeyDown={onKeyDown}
				className={cn(
					"w-full min-w-0 rounded-md border border-input bg-background px-2 py-0.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
					className,
				)}
			/>
		);
	}

	const shown = saving ?? value;

	return (
		<button
			type="button"
			disabled={saving !== undefined}
			onClick={start}
			className={cn(
				"group/editable inline-flex max-w-full items-center gap-1.5 text-start text-muted-foreground text-sm decoration-dotted hover:underline",
				className,
			)}
		>
			<span className="sr-only">Edit {label.toLowerCase()}:</span>{" "}
			<span className="truncate">{shown || placeholder}</span>
			<PencilSimpleIcon className="size-3.5 shrink-0 opacity-60 group-hover/editable:opacity-100" />
		</button>
	);
}
