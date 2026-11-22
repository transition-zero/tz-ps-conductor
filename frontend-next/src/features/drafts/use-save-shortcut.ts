import { useEffect } from "react";
import { editorPopupClass, endPopupEdit } from "@/components/data-grid/editor";
import { ON_MAC } from "@/features/drafts/constants";

// Cmd+S on a Mac, Ctrl+S elsewhere, in place of the browser's Save page. It stands
// aside for a key another handler took, a key held down, and while any dialog or
// popover is open, except a toast, which is a dialog that is not modal, and a cell's
// editor, which the grid draws as a dialog.
const OPEN_DIALOG = `[role=dialog]:not([aria-modal=false]):not(.${editorPopupClass}), [role=alertdialog]:not([aria-modal=false])`;

// The letter the key types, so a layout that moves S matches; the physical key only
// where the layout types no Latin letter.
const isS = (event: KeyboardEvent) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === "s"
		: event.code === "KeyS";

export function useSaveShortcut(onSave: () => void, enabled: boolean): void {
	useEffect(() => {
		if (!enabled) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				!isS(event) ||
				event.defaultPrevented
			)
				return;
			event.preventDefault();
			if (event.repeat || document.querySelector(OPEN_DIALOG) !== null) return;
			endPopupEdit();
			onSave();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onSave, enabled]);
}
