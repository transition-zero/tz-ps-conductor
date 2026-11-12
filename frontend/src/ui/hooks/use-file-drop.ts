import { type DragEvent, useCallback, useRef, useState } from "react";

export interface FileDrop {
	files: File[];
	// A dropped folder also shows in `files`; only its entry says it is a folder.
	entries: FileSystemEntry[];
}

export function holdsFiles(dataTransfer: DataTransfer | null): boolean {
	return Array.from(dataTransfer?.types ?? []).includes("Files");
}

// Only during the `drop` event: `items` is emptied once the event returns.
export function readDrop(dataTransfer: DataTransfer): FileDrop {
	const entries = Array.from(dataTransfer.items)
		.map((item) => item.webkitGetAsEntry())
		.filter((entry) => entry !== null);
	return { files: Array.from(dataTransfer.files), entries };
}

// The target's props take only a drag that holds files. `over` stays true while the
// drag moves between the target's children, which each fire their own enter and leave.
export function useFileDrop(onDrop: (drop: FileDrop) => void) {
	const depth = useRef(0);
	const [over, setOver] = useState(false);

	const targetProps = {
		onDragEnter: (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) {
				return;
			}
			event.preventDefault();
			depth.current += 1;
			setOver(true);
		},
		onDragOver: (event: DragEvent) => {
			if (holdsFiles(event.dataTransfer)) {
				event.preventDefault();
			}
		},
		onDragLeave: (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) {
				return;
			}
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) {
				setOver(false);
			}
		},
		onDrop: (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) {
				return;
			}
			event.preventDefault();
			depth.current = 0;
			setOver(false);
			onDrop(readDrop(event.dataTransfer));
		},
	};

	// A target that unmounts during a drag gets no `dragleave`, so its owner resets it.
	const reset = useCallback(() => {
		depth.current = 0;
		setOver(false);
	}, []);

	return { over, targetProps, reset };
}
