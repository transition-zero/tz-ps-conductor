import { useEffect } from "react";

// Cmd+S on a Mac, Ctrl+S elsewhere, in place of the browser's Save page. It stands
// aside for a key another handler took, a key held down, and while any dialog or
// popover is open, except a toast, which is a dialog that is not modal.
const OPEN_DIALOG =
	"[role=dialog]:not([aria-modal=false]), [role=alertdialog]:not([aria-modal=false])";

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

export function useSaveShortcut(onSave: () => void, enabled: boolean): void {
	useEffect(() => {
		if (!enabled) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				!(isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				event.code !== "KeyS" ||
				event.defaultPrevented
			)
				return;
			event.preventDefault();
			if (event.repeat || document.querySelector(OPEN_DIALOG) !== null) return;
			onSave();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onSave, enabled]);
}
