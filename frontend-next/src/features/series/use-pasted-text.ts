import { type RefObject, useEffect, useRef } from "react";

/**
 * The text of a paste no grid took, made with focus inside `scope`, or on the page
 * itself where `fromPage`. A grid that takes a paste prevents its default, and a paste
 * into a text field is the field's.
 */
export function usePastedText(
	scope: RefObject<HTMLElement | null>,
	onText: ((text: string) => void) | undefined,
	fromPage = false,
) {
	const latest = useRef(onText);
	useEffect(() => {
		latest.current = onText;
	}, [onText]);
	useEffect(() => {
		const listen = (event: ClipboardEvent) => {
			const take = latest.current;
			const active = document.activeElement;
			if (
				take === undefined ||
				event.defaultPrevented ||
				active instanceof HTMLInputElement ||
				active instanceof HTMLTextAreaElement ||
				(active instanceof HTMLElement && active.isContentEditable) ||
				!(
					scope.current?.contains(active) ||
					(fromPage && (active === null || active === document.body)) ||
					// A dialog focuses its own popup after a click on a part that takes no
					// focus, and the popup holds the scope.
					(active !== document.body &&
						scope.current !== null &&
						active?.contains(scope.current) === true)
				)
			) {
				return;
			}
			const text = event.clipboardData?.getData("text/plain") ?? "";
			if (text.trim() === "") {
				return;
			}
			event.preventDefault();
			take(text);
		};
		document.addEventListener("paste", listen);
		return () => document.removeEventListener("paste", listen);
	}, [scope, fromPage]);
}
