import { useEffect } from "react";

// Cmd+S on a Mac, Ctrl+S elsewhere, in place of the browser's Save page. It stands
// aside for a key another handler took, a key held down, and while a dialog or drawer
// is open, the Save dialog among them. A toast is a dialog that is not modal.
const OPEN_DIALOG =
	"[role=dialog]:not([aria-modal=false]), [role=alertdialog]:not([aria-modal=false])";

export function useSaveShortcut(onSave: () => void, enabled: boolean): void {
	useEffect(() => {
		if (!enabled) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				!(event.metaKey || event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				event.key.toLowerCase() !== "s" ||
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
