import { useEffect } from "react";

// Cmd+S on a Mac, Ctrl+S elsewhere, in place of the browser's Save page. It stands
// aside for a key another handler took, a key held down, and while a dialog is open,
// the Save dialog among them.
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
			if (
				event.repeat ||
				document.querySelector("[data-slot=dialog-content]") !== null
			)
				return;
			onSave();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onSave, enabled]);
}
