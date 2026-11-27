import { useEffect, useState } from "react";

const holdsFiles = (event: DragEvent) =>
	Array.from(event.dataTransfer?.types ?? []).includes("Files");

/** True while a file is dragged over the window; the shell's drop does the receiving. */
export function useFileOverWindow(): boolean {
	const [over, setOver] = useState(false);
	useEffect(() => {
		let depth = 0;
		const enter = (event: DragEvent) => {
			if (!holdsFiles(event)) return;
			depth += 1;
			setOver(true);
		};
		const leave = (event: DragEvent) => {
			if (!holdsFiles(event)) return;
			depth = Math.max(0, depth - 1);
			if (depth === 0) setOver(false);
		};
		const end = () => {
			depth = 0;
			setOver(false);
		};
		window.addEventListener("dragenter", enter);
		window.addEventListener("dragleave", leave);
		window.addEventListener("drop", end);
		return () => {
			window.removeEventListener("dragenter", enter);
			window.removeEventListener("dragleave", leave);
			window.removeEventListener("drop", end);
		};
	}, []);
	return over;
}
