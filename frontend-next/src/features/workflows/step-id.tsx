import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { isStepId, listIds, renameNode } from "@/features/workflows/form";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";

/** The step's id, which a click turns into a field to rename it. */
export function StepId({ id }: { id: string }) {
	const { t } = useLingui();
	const { edit, form } = useEditor();
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState(id);
	const taken = listIds(form).filter((held) => held !== id);
	const isValid = isStepId(text) && !taken.includes(text);
	const commit = () => {
		if (isValid && text !== id) {
			edit((held) => renameNode(held, id, text));
			useEditorStore.setState({ selectedId: text, focusId: text });
		}
		setEditing(false);
	};
	if (editing)
		return (
			<input
				ref={(element) => element?.focus()}
				aria-label={t`Step id`}
				aria-invalid={!isValid || undefined}
				value={text}
				onChange={(event) => setText(event.target.value)}
				onBlur={commit}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.key === "Enter") commit();
					if (event.key === "Escape") {
						setText(id);
						setEditing(false);
					}
				}}
				className={cn(
					"ms-0.5 h-5 rounded-sm bg-accent px-1 font-mono text-xs outline-none field-sizing-content focus:ring-2 focus:ring-ring/60",
					!isValid && "text-destructive",
				)}
			/>
		);
	return (
		<button
			type="button"
			title={t`Rename the step`}
			onClick={(event) => {
				event.stopPropagation();
				setText(id);
				setEditing(true);
			}}
			className="ms-0.5 rounded-sm px-0.5 font-mono text-xs text-foreground-faint hover:bg-accent hover:text-foreground"
		>
			{id}
		</button>
	);
}
