import type { KeyboardEvent } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { isKey } from "@/features/workflows/use-workflow-history-shortcuts";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowRunTarget } from "@/features/workflows/use-workflow-run-target";

/**
 * The node's menu as keys: ⌥↑ and ⌥↓ move it, ⌘D duplicates it, ⌫ deletes it and ⇧↵
 * runs to it, with Alt and Ctrl off a Mac. True when the key was one of them. A held ⇧↵
 * starts once: its repeats would start another run each time one ends.
 */
export function useWorkflowNodeShortcuts(
	path: string,
): (event: KeyboardEvent) => boolean {
	const actions = useWorkflowNodeActions(path);
	const { isLive } = useWorkflowRunContext();
	const { start, isStarting } = useStartWorkflowRun();
	const { key } = useWorkflowRunTarget(path);
	return (event) => {
		if (actions.isReadOnly) return false;
		if (
			event.key === "Enter" &&
			event.shiftKey &&
			!event.altKey &&
			!event.metaKey &&
			!event.ctrlKey
		) {
			if (key === undefined) return false;
			event.preventDefault();
			if (!isLive && !isStarting && !event.repeat) start({ upTo: key });
			return true;
		}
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
