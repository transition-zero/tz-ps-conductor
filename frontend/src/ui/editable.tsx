import { mergeProps } from "@base-ui/react/merge-props";
import { useLingui } from "@lingui/react/macro";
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
	label: string;
	previewRef: React.RefObject<HTMLElement | null>;
	rootRef: React.RefObject<HTMLDivElement | null>;
	editorRef: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
	reopened: React.RefObject<boolean>;
	multiline: React.RefObject<boolean>;
	start: () => void;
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
	"aria-label": string;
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
	const rootRef = React.useRef<HTMLDivElement>(null);
	const editorRef = React.useRef<HTMLInputElement | HTMLTextAreaElement>(null);
	const reopened = React.useRef(false);
	// Set before onSubmit or onCancel runs: either may move focus, and the blur that
	// follows must not save again.
	const finished = React.useRef(false);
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
		reopened.current = false;
		setDraft(null);
		setEditing(true);
	};

	const cancel = (refocus: boolean) => {
		finished.current = true;
		reopened.current = false;
		refocusPreview.current = refocus;
		setDraft(null);
		setEditing(false);
		onCancel?.();
	};

	const submit = async (next: string, refocus: boolean) => {
		reopened.current = false;
		const trimmed = next.trim();
		if (trimmed === value.trim() || (!multiline.current && trimmed === "")) {
			cancel(refocus);
			return;
		}
		finished.current = true;
		refocusPreview.current = refocus;
		setPending(trimmed);
		setEditing(false);
		try {
			await onSubmit(trimmed);
			setDraft(null);
		} catch {
			// A synchronous throw batches the close with the reopen, so `editing`
			// never changes and the effect that clears this never runs.
			finished.current = false;
			reopened.current = true;
			setDraft(next);
			setEditing(true);
		} finally {
			setPending(undefined);
		}
	};

	// A press holds its release across renders, and must compare with the value then.
	const latestSubmit = React.useRef(submit);
	React.useLayoutEffect(() => {
		latestSubmit.current = submit;
	});

	React.useEffect(() => {
		if (editing) finished.current = false;
	}, [editing]);

	const wasOpen = React.useRef(editingProp);
	React.useEffect(() => {
		if (wasOpen.current && editingProp === false) {
			setDraft(null);
			reopened.current = false;
		}
		wasOpen.current = editingProp;
	}, [editingProp]);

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
		rootRef,
		editorRef,
		reopened,
		multiline,
		start,
		submit: (next, refocus) => void submit(next, refocus),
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
				{...mergeProps<"div">(
					{
						// Safari and Firefox on macOS give a pressed button no focus, so the
						// editor's blur names no target; the press says it stayed inside.
						onPointerDown: () => {
							pressedInside.current = true;
							const release = () => {
								window.removeEventListener("pointerup", release, true);
								window.removeEventListener("pointercancel", release, true);
								pressedInside.current = false;
								// A press on text takes focus to the body, and nothing would
								// then save the open editor.
								const focus = document.activeElement;
								const editor = editorRef.current;
								if (focus === null || focus === document.body) editor?.focus();
								else if (
									editor !== null &&
									!finished.current &&
									!rootRef.current?.contains(focus)
								)
									void latestSubmit.current(editor.value, false);
							};
							window.addEventListener("pointerup", release, true);
							window.addEventListener("pointercancel", release, true);
						},
						onKeyDown: (event) => {
							if (!editing || event.key !== "Escape") return;
							// Safari reports a composing IME's keys by keyCode 229 alone.
							if (event.nativeEvent.isComposing || event.keyCode === 229)
								return;
							event.preventDefault();
							cancel(true);
						},
						onBlur: (event) => {
							if (!editing || finished.current || pressedInside.current) return;
							if (!document.hasFocus()) return;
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
	"aria-describedby": callerDescribedBy,
	...props
}: Omit<React.ComponentProps<"button">, "ref"> & {
	ref?: React.Ref<HTMLElement>;
}) {
	const { t } = useLingui();
	const describedBy = React.useId();
	const { shown, editing, readOnly, placeholder, label, previewRef, start } =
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
				aria-describedby={callerDescribedBy}
				ref={refs}
				data-slot="editable-preview"
				data-empty={shown === "" ? "" : undefined}
				className={cn(
					box,
					"block max-w-full border-transparent whitespace-pre-line",
					className,
				)}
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
				"relative block max-w-full border-transparent pe-8 text-start whitespace-pre-line transition-colors outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
				className,
			)}
			{...mergeProps<"button">(
				{
					onClick: start,
					"aria-describedby": callerDescribedBy
						? `${describedBy} ${callerDescribedBy}`
						: describedBy,
					"aria-label": text ? undefined : t`Edit ${label}`,
				},
				props,
			)}
			ref={refs}
		>
			{text}
			<PencilIcon
				aria-hidden
				className="absolute end-2 top-[calc(0.5lh-0.5rem)] size-4 text-foreground-faint opacity-0 transition-opacity group-hover/editable:opacity-100 group-focus-within/editable:opacity-100"
			/>
			<span id={describedBy} hidden>
				{t`Edit ${label}`}
			</span>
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
		submit,
		multiline: kind,
		rootRef,
		editorRef,
		reopened,
	} = useEditable();
	const ref = React.useRef<E>(null);
	React.useEffect(() => {
		if (!editing) return;
		kind.current = multiline;
		editorRef.current = ref.current;
		const wasReopened = reopened.current;
		reopened.current = false;
		const focus = document.activeElement;
		// A refused save reopens the editor; it must not take focus from wherever the
		// person has gone since.
		if (
			!wasReopened ||
			focus === document.body ||
			rootRef.current?.contains(focus)
		) {
			ref.current?.focus();
			ref.current?.select();
		}
		return () => {
			editorRef.current = null;
		};
	}, [editing, kind, multiline, editorRef, reopened, rootRef]);
	return {
		editing,
		ref,
		props: {
			value: draft,
			"aria-label": label,
			onChange: (event: React.ChangeEvent<E>) => setDraft(event.target.value),
			onKeyDown: (event: React.KeyboardEvent<E>) => {
				// Safari reports a composing IME's Enter by keyCode 229 alone.
				if (event.nativeEvent.isComposing || event.keyCode === 229) return;
				if (event.key === "Enter" && !event.shiftKey) {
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
