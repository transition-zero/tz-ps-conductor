import { mergeProps } from "@base-ui/react/merge-props";
import * as React from "react";
import { cn } from "@/lib/utils";
import { PencilIcon } from "@/ui/icons";

type EditableContextValue = {
	shown: string;
	draft: string;
	setDraft: (draft: string) => void;
	editing: boolean;
	readOnly: boolean;
	placeholder?: string;
	label?: string;
	rootRef: React.RefObject<HTMLDivElement | null>;
	start: () => void;
	cancel: () => void;
	submit: (draft: string, multiline: boolean) => void;
};

const EditableContext = React.createContext<EditableContextValue | null>(null);

function useEditable() {
	const context = React.useContext(EditableContext);
	if (context === null)
		throw new Error("An Editable part must sit inside an Editable.");
	return context;
}

type EditableProps = Omit<React.ComponentProps<"div">, "onSubmit" | "ref"> & {
	value: string;
	/** A rejection reopens the editor with the draft; the caller reports why. */
	onSubmit: (next: string) => Promise<unknown> | undefined;
	placeholder?: string;
	readOnly?: boolean;
	editing?: boolean;
	onEditingChange?: (editing: boolean) => void;
	/** Escape, or a submit that changes nothing. */
	onCancel?: () => void;
	"aria-label"?: string;
};

function Editable({
	value,
	onSubmit,
	placeholder,
	readOnly = false,
	editing: editingProp,
	onEditingChange,
	onCancel,
	"aria-label": label,
	className,
	...props
}: EditableProps) {
	const rootRef = React.useRef<HTMLDivElement>(null);
	const [ownEditing, setOwnEditing] = React.useState(false);
	// Null follows `value`, so the editor opens on what the page shows now.
	const [draft, setDraft] = React.useState<string | null>(null);
	const [pending, setPending] = React.useState<string>();
	const editing = !readOnly && (editingProp ?? ownEditing);

	const setEditing = (next: boolean) => {
		setOwnEditing(next);
		onEditingChange?.(next);
	};

	const start = () => {
		if (readOnly || pending !== undefined) return;
		setDraft(null);
		setEditing(true);
	};

	const cancel = () => {
		setDraft(null);
		setEditing(false);
		onCancel?.();
	};

	const submit = async (next: string, multiline: boolean) => {
		const trimmed = next.trim();
		if (trimmed === value.trim() || (!multiline && trimmed === "")) {
			cancel();
			return;
		}
		setPending(trimmed);
		setEditing(false);
		try {
			await onSubmit(trimmed);
			setDraft(null);
		} catch {
			setDraft(next);
			setEditing(true);
		} finally {
			setPending(undefined);
		}
	};

	const context: EditableContextValue = {
		shown: pending ?? value,
		draft: draft ?? value,
		setDraft,
		editing,
		readOnly,
		placeholder,
		label,
		rootRef,
		start,
		cancel,
		submit: (next, multiline) => void submit(next, multiline),
	};

	return (
		<EditableContext.Provider value={context}>
			<div
				ref={rootRef}
				data-slot="editable"
				data-editing={editing ? "" : undefined}
				data-readonly={readOnly ? "" : undefined}
				data-empty={context.shown === "" ? "" : undefined}
				className={cn("group/editable min-w-0", className)}
				{...props}
			/>
		</EditableContext.Provider>
	);
}

const box =
	"rounded-md border px-2 [font:inherit] tracking-[inherit] text-[color:inherit]";

function EditablePreview({
	className,
	...props
}: React.ComponentProps<"button">) {
	const { shown, editing, readOnly, placeholder, start } = useEditable();
	if (editing) return null;
	const text = shown === "" ? placeholder : shown;
	if (readOnly)
		return (
			<span
				data-slot="editable-preview"
				data-empty={shown === "" ? "" : undefined}
				className={cn(box, "block max-w-full border-transparent", className)}
			>
				{text}
			</span>
		);
	return (
		<button
			type="button"
			data-slot="editable-preview"
			data-empty={shown === "" ? "" : undefined}
			onClick={start}
			className={cn(
				box,
				"relative block max-w-full border-transparent pe-8 text-start transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
				className,
			)}
			{...props}
		>
			{text}
			<PencilIcon
				aria-hidden
				className="absolute end-2 top-[calc(0.5lh-0.5rem)] size-4 text-muted-foreground opacity-0 transition-opacity group-hover/editable:opacity-100 group-focus-within/editable:opacity-100"
			/>
		</button>
	);
}

function useEditorProps<E extends HTMLInputElement | HTMLTextAreaElement>(
	multiline: boolean,
) {
	const { draft, setDraft, editing, label, rootRef, cancel, submit } =
		useEditable();
	const ref = React.useRef<E>(null);
	React.useEffect(() => {
		if (!editing) return;
		ref.current?.focus();
		ref.current?.select();
	}, [editing]);
	return {
		editing,
		ref,
		props: {
			value: draft,
			"aria-label": label,
			onChange: (event: React.ChangeEvent<E>) => setDraft(event.target.value),
			onBlur: (event: React.FocusEvent<E>) => {
				if (rootRef.current?.contains(event.relatedTarget)) return;
				submit(event.currentTarget.value, multiline);
			},
			onKeyDown: (event: React.KeyboardEvent<E>) => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Escape") {
					event.preventDefault();
					cancel();
				} else if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					submit(event.currentTarget.value, multiline);
				}
			},
		},
	};
}

const editor =
	"min-w-0 border-ring bg-transparent ring-2 ring-ring/25 outline-none field-sizing-content aria-invalid:border-destructive aria-invalid:ring-destructive/20";

function EditableInput({
	className,
	ref,
	...props
}: React.ComponentProps<"input">) {
	const editor_ = useEditorProps<HTMLInputElement>(false);
	if (!editor_.editing) return null;
	return (
		<input
			data-slot="editable-input"
			className={cn(box, editor, "max-w-full", className)}
			{...mergeProps<"input">(editor_.props, props)}
			ref={(node) => {
				editor_.ref.current = node;
				if (typeof ref === "function") ref(node);
				else if (ref) ref.current = node;
			}}
		/>
	);
}

function EditableTextarea({
	className,
	ref,
	...props
}: React.ComponentProps<"textarea">) {
	const editor_ = useEditorProps<HTMLTextAreaElement>(true);
	if (!editor_.editing) return null;
	return (
		<textarea
			data-slot="editable-textarea"
			rows={2}
			className={cn(box, editor, "w-full resize-none", className)}
			{...mergeProps<"textarea">(editor_.props, props)}
			ref={(node) => {
				editor_.ref.current = node;
				if (typeof ref === "function") ref(node);
				else if (ref) ref.current = node;
			}}
		/>
	);
}

export { Editable, EditableInput, EditablePreview, EditableTextarea };
