import { useEffect } from "react";
import { editorPopupClass } from "@/components/data-grid/editor";
import { ON_MAC } from "@/features/drafts/constants";

const isZ = (event: KeyboardEvent) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === "z"
		: event.code === "KeyZ";

export function useUndoShortcut(onUndo: () => void, enabled: boolean): void {
	useEffect(() => {
		if (!enabled) return;
		const pending = new Set<ReturnType<typeof setTimeout>>();
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				!isZ(event)
			)
				return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.isContentEditable ||
					target.closest(
						`[role="dialog"]:not(.${editorPopupClass}),[role="alertdialog"]`,
					))
			)
				return;
			const timer = setTimeout(() => {
				pending.delete(timer);
				if (!event.defaultPrevented) onUndo();
			});
			pending.add(timer);
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
			for (const timer of pending) clearTimeout(timer);
		};
	}, [onUndo, enabled]);
}
