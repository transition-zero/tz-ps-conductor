import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { KeyboardEvent } from "react";
import {
	duplicateNode,
	findNode,
	findPlace,
	insertCopy,
	listIds,
	moveNode,
	removeNode,
} from "@/features/workflows/form";
import { useEditorStore } from "@/features/workflows/use-editor-store";

/** Moves the focus, and makes the edits, a node takes from the keyboard. */
export function handleNodeKeys(
	event: KeyboardEvent<HTMLElement>,
	id: string,
	edit: (change: (form: WorkflowForm) => WorkflowForm) => void,
	readForm: () => WorkflowForm,
) {
	const mod = event.metaKey || event.ctrlKey;
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if (event.altKey) {
			edit((form) => moveNode(form, id, event.key === "ArrowUp" ? -1 : 1));
			useEditorStore.setState({ focusId: id });
			return;
		}
		const all = [...document.querySelectorAll<HTMLElement>("[data-node-id]")];
		const at = all.findIndex((held) => held.dataset.nodeId === id);
		all[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
		return;
	}
	if (event.key === "Enter" && !event.shiftKey && !mod) {
		event.preventDefault();
		const place = findPlace(readForm(), id);
		if (place !== undefined)
			useEditorStore.setState({
				browser: {
					at: `after:${id}`,
					place: { ...place, index: place.index + 1 },
				},
			});
		return;
	}
	if (event.key === "Delete" || event.key === "Backspace") {
		event.preventDefault();
		const ids = listIds(readForm());
		const next = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1];
		edit((form) => removeNode(form, id));
		useEditorStore.setState({ focusId: next, selectedId: next });
		return;
	}
	if (mod && event.key.toLowerCase() === "c") {
		event.preventDefault();
		const node = findNode(readForm(), id);
		if (node !== undefined)
			useEditorStore.setState({ clipboard: structuredClone(node) });
		return;
	}
	if (mod && event.key.toLowerCase() === "x") {
		event.preventDefault();
		const node = findNode(readForm(), id);
		if (node === undefined) return;
		useEditorStore.setState({ clipboard: structuredClone(node) });
		const ids = listIds(readForm());
		const next = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1];
		edit((form) => removeNode(form, id));
		useEditorStore.setState({ focusId: next, selectedId: next });
		return;
	}
	if (mod && event.key.toLowerCase() === "v") {
		event.preventDefault();
		const copied = useEditorStore.getState().clipboard;
		const place = findPlace(readForm(), id);
		if (copied === undefined || place === undefined) return;
		const result = insertCopy(readForm(), copied, {
			...place,
			index: place.index + 1,
		});
		edit(() => result.form);
		useEditorStore.setState({ focusId: result.id, selectedId: result.id });
		return;
	}
	if (mod && event.key.toLowerCase() === "d") {
		event.preventDefault();
		const result = duplicateNode(readForm(), id);
		edit(() => result.form);
		useEditorStore.setState({ focusId: result.id, selectedId: result.id });
	}
}
