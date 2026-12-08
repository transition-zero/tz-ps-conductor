import { useEffect, useRef } from "react";
import {
	editorPopupClass,
	endPopupEdit,
	hasPopupEdit,
} from "@/components/data-grid/editor";
import { ON_MAC } from "@/features/drafts/constants";
import { draftsSettled } from "@/features/drafts/store";

// Marks a modal dialog that edits the draft in place, such as the map's Full view, where
// the save and undo shortcuts still work.
export const inPlaceDialogClass = "draft-in-place";

// Cmd+S on a Mac, Ctrl+S elsewhere, in place of the browser's Save page. It stands
// aside for a key another handler took, a key held down, and while any dialog or
// popover is open, except a toast, which is a dialog that is not modal, a cell's
// editor, which the grid draws as a dialog, and a dialog that edits the draft in place.
const OPEN_DIALOG = `[role=dialog]:not([aria-modal=false]):not(.${editorPopupClass}):not(.${inPlaceDialogClass}), [role=alertdialog]:not([aria-modal=false])`;

// The letter the key types, so a layout that moves S matches; the physical key only
// where the layout types no Latin letter.
const isS = (event: KeyboardEvent) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === "s"
		: event.code === "KeyS";

// `writable` and `savable` are read when the key lands. It stays quiet, leaving the
// browser's Save page, unless the tab writes the draft and the draft has something to
// save or a cell's editor is open and may yet make one.
export function useSaveShortcut(
	onSave: () => void,
	writable: () => boolean,
	savable: () => boolean,
): void {
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				!isS(event) ||
				event.defaultPrevented ||
				!writable()
			)
				return;
			const editing = hasPopupEdit();
			if (!editing && !savable()) return;
			event.preventDefault();
			if (event.repeat || document.querySelector(OPEN_DIALOG) !== null) return;
			if (!editing) {
				onSave();
				return;
			}
			if (!endPopupEdit()) return;
			// The editor commits as it unmounts, a task on.
			void new Promise((resolve) => setTimeout(resolve))
				.then(draftsSettled)
				.then(() => {
					if (
						mounted.current &&
						writable() &&
						savable() &&
						document.querySelector(OPEN_DIALOG) === null
					)
						onSave();
				});
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onSave, writable, savable]);
}
