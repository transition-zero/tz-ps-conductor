import { useEffect } from "react";
import { ON_MAC } from "@/features/drafts/constants";

// The letter the key types, so a layout that moves it matches; the physical key only
// where the layout types no Latin letter.
export const isKey = (
	event: Pick<KeyboardEvent, "key" | "code">,
	letter: string,
) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === letter
		: event.code === `Key${letter.toUpperCase()}`;

// ⌘Z and ⇧⌘Z on a Mac; Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y elsewhere. They stand aside in a
// field, where the browser's own undo wins, in a list a picker opens, and in a dialog.
export function useWorkflowHistoryShortcuts({
	undo,
	redo,
	canUndo,
	canRedo,
}: {
	undo: () => void;
	redo: () => void;
	canUndo: boolean;
	canRedo: boolean;
}): void {
	useEffect(() => {
		if (!canUndo && !canRedo) return;
		const onKey = (event: KeyboardEvent) => {
			if (!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey)) return;
			if (event.altKey || event.defaultPrevented) return;
			const isRedo =
				(isKey(event, "z") && event.shiftKey) ||
				(!ON_MAC && !event.shiftKey && isKey(event, "y"));
			const isUndo = isKey(event, "z") && !event.shiftKey;
			if (!isUndo && !isRedo) return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.isContentEditable ||
					target.closest(
						'[role="dialog"],[role="alertdialog"],[role="combobox"],[role="listbox"],[role="option"]',
					))
			)
				return;
			if (isUndo && canUndo) {
				event.preventDefault();
				undo();
			} else if (isRedo && canRedo) {
				event.preventDefault();
				redo();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [undo, redo, canUndo, canRedo]);
}
