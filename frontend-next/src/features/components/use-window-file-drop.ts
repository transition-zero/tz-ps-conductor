import { useEffect, useRef } from "react";

const holdsFiles = (event: DragEvent) =>
	event.dataTransfer?.types.includes("Files") === true;

/**
 * Takes every file dragged onto the window, so neither the browser
 * nor the desktop window opens the file, and hands a drop to `onFiles` unless a modal
 * dialog is open: one that takes files takes its own drops.
 */
export function useWindowFileDrop(onFiles: (files: File[]) => void) {
	const latest = useRef(onFiles);
	useEffect(() => {
		latest.current = onFiles;
	});
	useEffect(() => {
		const over = (event: DragEvent) => {
			if (holdsFiles(event)) event.preventDefault();
		};
		const drop = (event: DragEvent) => {
			if (!holdsFiles(event)) return;
			event.preventDefault();
			const dialog = document.querySelector(
				'[data-slot="dialog-content"], [role="alertdialog"]',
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
	}, []);
}
