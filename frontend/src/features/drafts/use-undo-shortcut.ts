import { useEffect } from "react";
import { editorPopupClass } from "@/components/data-grid/editor";
import { ON_MAC } from "@/features/drafts/constants";
import { inPlaceDialogClass } from "@/features/drafts/use-save-shortcut";

// The letter the key types, so a layout that moves Z matches; the physical key only
// where the layout types no Latin letter.
const isZ = (event: KeyboardEvent) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === "z"
		: event.code === "KeyZ";

// Cmd+Z on a Mac, Ctrl+Z elsewhere. It stands aside in a text field, where the
// browser's own undo wins, inside a dialog but not a cell's editor or a dialog that edits the draft in place, for Shift (redo,
// which drafts lack), and for a key another handler took: the check waits a task, not a
// microtask, since a browser runs microtasks between the listeners of a key it dispatches.
export function useUndoShortcut(onUndo: () => void, enabled: boolean): void {
	useEffect(() => {
		if (!enabled) return;
		const pending = new Set<ReturnType<typeof setTimeout>>();
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				!isZ(event)
			)
				return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.isContentEditable ||
					target.closest(
						`[role="dialog"]:not(.${editorPopupClass}):not(.${inPlaceDialogClass}),[role="alertdialog"]`,
					))
			)
				return;
			const timer = setTimeout(() => {
				pending.delete(timer);
				if (!event.defaultPrevented) onUndo();
			});
			pending.add(timer);
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
			for (const timer of pending) clearTimeout(timer);
		};
	}, [onUndo, enabled]);
}
