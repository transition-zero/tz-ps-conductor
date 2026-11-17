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
	previewRef: React.RefObject<HTMLElement | null>;
	multiline: React.RefObject<boolean>;
	start: () => void;
	cancel: (refocus: boolean) => void;
	submit: (draft: string, refocus: boolean) => void;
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
	/** May return a Promise, which the preview waits on showing `next`. A rejection
	 * reopens the editor with the draft; the caller reports why. */
	onSubmit: (next: string) => unknown;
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
	const [ownEditing, setOwnEditing] = React.useState(false);
	// Null follows `value`, so the editor opens on what the page shows now.
	const [draft, setDraft] = React.useState<string | null>(null);
	const [pending, setPending] = React.useState<string>();
	const pressedInside = React.useRef(false);
	const refocusPreview = React.useRef(false);
	const previewRef = React.useRef<HTMLElement>(null);
	const multiline = React.useRef(false);
	const editing =
		!readOnly && pending === undefined && (editingProp ?? ownEditing);

	const setEditing = (next: boolean) => {
		setOwnEditing(next);
		onEditingChange?.(next);
	};

	const start = () => {
		if (readOnly || pending !== undefined) return;
		setDraft(null);
		setEditing(true);
	};

	const cancel = (refocus: boolean) => {
		refocusPreview.current = refocus;
		setDraft(null);
		setEditing(false);
		onCancel?.();
	};

	const submit = async (next: string, refocus: boolean) => {
		const trimmed = next.trim();
		if (trimmed === value.trim() || (!multiline.current && trimmed === "")) {
			cancel(refocus);
			return;
		}
		refocusPreview.current = refocus;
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

	React.useEffect(() => {
		if (editing || !refocusPreview.current) return;
		refocusPreview.current = false;
		previewRef.current?.focus();
	});

	const context: EditableContextValue = {
		shown: pending ?? value,
		draft: draft ?? value,
		setDraft,
		editing,
		readOnly,
		placeholder,
		label,
		previewRef,
		multiline,
		start,
		cancel,
		submit: (next, refocus) => void submit(next, refocus),
	};

	return (
		<EditableContext.Provider value={context}>
			<div
				data-slot="editable"
				data-editing={editing ? "" : undefined}
				data-readonly={readOnly ? "" : undefined}
				data-empty={context.shown === "" ? "" : undefined}
				className={cn("group/editable min-w-0", className)}
				{...mergeProps<"div">(
					{
						// Safari and Firefox on macOS give a pressed button no focus, so the
						// editor's blur names no target; the press says it stayed inside.
						onPointerDown: () => {
							pressedInside.current = true;
							window.addEventListener(
								"pointerup",
								() => {
									pressedInside.current = false;
								},
								{ once: true, capture: true },
							);
						},
						onBlur: (event) => {
							if (!editing || pressedInside.current) return;
							if (event.currentTarget.contains(event.relatedTarget)) return;
							void submit(draft ?? value, false);
						},
					},
					props,
				)}
			/>
		</EditableContext.Provider>
	);
}

const box =
	"rounded-md border px-2 [font:inherit] tracking-[inherit] text-[color:inherit]";

function EditablePreview({
	className,
	ref,
	...props
}: Omit<React.ComponentProps<"button">, "ref"> & {
	ref?: React.Ref<HTMLElement>;
}) {
	const { shown, editing, readOnly, placeholder, previewRef, start } =
		useEditable();
	if (editing) return null;
	const text = shown === "" ? placeholder : shown;
	const refs = (node: HTMLElement | null) => {
		previewRef.current = node;
		if (typeof ref === "function") ref(node);
		else if (ref) ref.current = node;
	};
	if (readOnly)
		return (
			<span
				{...(props as React.ComponentProps<"span">)}
				ref={refs}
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
			className={cn(
				box,
				"relative block max-w-full border-transparent pe-8 text-start transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
				className,
			)}
			{...mergeProps<"button">({ onClick: start }, props)}
			ref={refs}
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
	const {
		draft,
		setDraft,
		editing,
		label,
		cancel,
		submit,
		multiline: kind,
	} = useEditable();
	const ref = React.useRef<E>(null);
	React.useEffect(() => {
		if (!editing) return;
		kind.current = multiline;
		ref.current?.focus();
		ref.current?.select();
	}, [editing, kind, multiline]);
	return {
		editing,
		ref,
		props: {
			value: draft,
			"aria-label": label,
			onChange: (event: React.ChangeEvent<E>) => setDraft(event.target.value),
			onKeyDown: (event: React.KeyboardEvent<E>) => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Escape") {
					event.preventDefault();
					cancel(true);
				} else if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					submit(event.currentTarget.value, true);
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
