import { type DragEvent, useRef, useState } from "react";

export interface FileDrop {
	files: File[];
	// A dropped folder also shows in `files`; only its entry says it is a folder.
	entries: FileSystemEntry[];
}

function holdsFiles(event: DragEvent): boolean {
	return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

// The target's props take only a drag that holds files. `over` stays true while the
// drag moves between the target's children, which each fire their own enter and leave.
export function useFileDrop(onDrop: (drop: FileDrop) => void) {
	const depth = useRef(0);
	const [over, setOver] = useState(false);

	const targetProps = {
		onDragEnter: (event: DragEvent) => {
			if (!holdsFiles(event)) {
				return;
			}
			event.preventDefault();
			depth.current += 1;
			setOver(true);
		},
		onDragOver: (event: DragEvent) => {
			if (holdsFiles(event)) {
				event.preventDefault();
			}
		},
		onDragLeave: (event: DragEvent) => {
			if (!holdsFiles(event)) {
				return;
			}
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) {
				setOver(false);
			}
		},
		onDrop: (event: DragEvent) => {
			if (!holdsFiles(event)) {
				return;
			}
			event.preventDefault();
			depth.current = 0;
			setOver(false);
			// `items` is emptied once the drop event returns.
			const entries = Array.from(event.dataTransfer.items)
				.map((item) => item.webkitGetAsEntry())
				.filter((entry) => entry !== null);
			onDrop({ files: Array.from(event.dataTransfer.files), entries });
		},
	};

	return { over, targetProps };
}
