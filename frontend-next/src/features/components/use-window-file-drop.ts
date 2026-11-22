import { useEffect, useRef } from "react";

const holdsFiles = (event: DragEvent) =>
	event.dataTransfer?.types.includes("Files") === true;

// While `enabled`, takes every file dragged onto the window, so neither the browser
// nor the desktop window opens the file, and hands a drop to `onFiles` unless a dialog
// other than a toast is open: one that takes files takes its own drops.
export function useWindowFileDrop(
	enabled: boolean,
	onFiles: (files: File[]) => void,
) {
	const latest = useRef(onFiles);
	useEffect(() => {
		latest.current = onFiles;
	});
	useEffect(() => {
		if (!enabled) return;
		const over = (event: DragEvent) => {
			if (holdsFiles(event)) event.preventDefault();
		};
		const drop = (event: DragEvent) => {
			if (!holdsFiles(event)) return;
			event.preventDefault();
			const dialog = document.querySelector(
				'[role="dialog"]:not([data-slot="toast"]), [role="alertdialog"]',
			);
			if (dialog !== null) return;
			latest.current([...(event.dataTransfer?.files ?? [])]);
		};
		window.addEventListener("dragover", over);
		window.addEventListener("drop", drop);
		return () => {
			window.removeEventListener("dragover", over);
			window.removeEventListener("drop", drop);
		};
	}, [enabled]);
}
