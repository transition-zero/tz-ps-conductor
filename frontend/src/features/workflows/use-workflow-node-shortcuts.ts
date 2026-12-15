import type { KeyboardEvent } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { isKey } from "@/features/workflows/use-workflow-history-shortcuts";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";

/**
 * The node's menu as keys: ⌥↑ and ⌥↓ move it, ⌘D duplicates it and ⌫ deletes it, with
 * Alt and Ctrl off a Mac. True when the key was one of them.
 */
export function useWorkflowNodeShortcuts(
	id: string,
): (event: KeyboardEvent) => boolean {
	const actions = useWorkflowNodeActions(id);
	return (event) => {
		if (actions.isReadOnly) return false;
		const isMod = ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey;
		const isPlain = !event.altKey && !event.metaKey && !event.ctrlKey;
		let act: (() => void) | undefined;
		if (event.altKey && !isMod && event.key === "ArrowUp")
			act = actions.canMoveUp ? actions.moveUp : () => {};
		else if (event.altKey && !isMod && event.key === "ArrowDown")
			act = actions.canMoveDown ? actions.moveDown : () => {};
		else if (isMod && !event.altKey && isKey(event, "d"))
			act = actions.duplicate;
		else if (isPlain && (event.key === "Backspace" || event.key === "Delete"))
			act = actions.remove;
		if (act === undefined || event.shiftKey) return false;
		event.preventDefault();
		act();
		return true;
	};
}
