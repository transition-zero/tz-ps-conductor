import { useEffect } from "react";
import { ON_MAC } from "@/features/drafts/constants";

// A toast is a dialog that is not modal, which leaves the key to the editor.
const OPEN_DIALOG = "[role=dialog]:not([aria-modal=false]), [role=alertdialog]";

const OVERLAY =
	"[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

/**
 * ⌘↵, Ctrl+Enter off a Mac: Save and run, anywhere in the editor but inside a dialog,
 * a menu or a popover. `canRun` is read when the key lands.
 */
export function useWorkflowRunShortcut(
	run: () => void,
	canRun: () => boolean,
): void {
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.key !== "Enter" ||
				event.shiftKey ||
				event.altKey ||
				event.defaultPrevented ||
				event.repeat
			)
				return;
			const target = event.target instanceof Element ? event.target : null;
			if (
				target?.closest(OVERLAY) != null ||
				document.querySelector(OPEN_DIALOG) !== null ||
				!canRun()
			)
				return;
			event.preventDefault();
			run();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [run, canRun]);
}
