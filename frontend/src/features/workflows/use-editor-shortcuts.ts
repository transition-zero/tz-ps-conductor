import { useEffect, useRef } from "react";

export interface EditorShortcuts {
	undo: () => void;
	redo: () => void;
	save: () => void;
	run: () => void;
	runToSelected: () => void;
	deselect: () => void;
}

function isTyping(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable ||
			["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
	);
}

/** ⌘Z, ⇧⌘Z, ⌘S, ⌘↵ and ⇧↵ anywhere in the editor; undo and redo leave a field's own alone. */
export function useEditorShortcuts(shortcuts: EditorShortcuts) {
	const latest = useRef(shortcuts);
	latest.current = shortcuts;
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const held = latest.current;
			const mod = event.metaKey || event.ctrlKey;
			const typing = isTyping(event.target);
			if (mod && event.key.toLowerCase() === "z" && !typing) {
				event.preventDefault();
				if (event.shiftKey) held.redo();
				else held.undo();
			} else if (mod && event.key.toLowerCase() === "y" && !typing) {
				event.preventDefault();
				held.redo();
			} else if (mod && event.key.toLowerCase() === "s") {
				event.preventDefault();
				held.save();
			} else if (mod && event.key === "Enter") {
				event.preventDefault();
				held.run();
			} else if (event.shiftKey && event.key === "Enter" && !typing) {
				event.preventDefault();
				held.runToSelected();
			} else if (event.key === "Escape" && !typing) {
				held.deselect();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);
}
