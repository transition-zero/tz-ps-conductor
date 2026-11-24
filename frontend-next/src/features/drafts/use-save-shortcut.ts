import { useEffect, useRef } from "react";
import {
	editorPopupClass,
	endPopupEdit,
	hasPopupEdit,
} from "@/components/data-grid/editor";
import { ON_MAC } from "@/features/drafts/constants";
import { draftsSettled } from "@/features/drafts/store";

const OPEN_DIALOG = `[role=dialog]:not([aria-modal=false]):not(.${editorPopupClass}), [role=alertdialog]:not([aria-modal=false])`;

const isS = (event: KeyboardEvent) =>
	/^[a-z]$/i.test(event.key)
		? event.key.toLowerCase() === "s"
		: event.code === "KeyS";

export function useSaveShortcut(
	onSave: () => void,
	savable: () => boolean,
): void {
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				!(ON_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
				event.shiftKey ||
				event.altKey ||
				!isS(event) ||
				event.defaultPrevented
			)
				return;
			const editing = hasPopupEdit();
			if (!editing && !savable()) return;
			event.preventDefault();
			if (event.repeat || document.querySelector(OPEN_DIALOG) !== null) return;
			if (!editing) {
				onSave();
				return;
			}
			if (!endPopupEdit()) return;
			void new Promise((resolve) => setTimeout(resolve))
				.then(draftsSettled)
				.then(() => {
					if (
						mounted.current &&
						savable() &&
						document.querySelector(OPEN_DIALOG) === null
					)
						onSave();
				});
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onSave, savable]);
}
