import { type RefObject, useEffect, useRef } from "react";

export const PASTED_FILE_NAME = "clipboard.csv";

/**
 * A paste no grid took, made with focus inside `scope`, or on the page itself where
 * `fromPage`, as a CSV file. A grid that takes a paste prevents its default, and a paste
 * into a text field is the field's.
 */
export function usePastedFile(
	scope: RefObject<HTMLElement | null>,
	onFile: ((file: File) => void) | undefined,
	fromPage = false,
) {
	const latest = useRef(onFile);
	useEffect(() => {
		latest.current = onFile;
	}, [onFile]);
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
					(fromPage && (active === null || active === document.body))
				)
			) {
				return;
			}
			const text = event.clipboardData?.getData("text/plain") ?? "";
			if (text.trim() === "") {
				return;
			}
			event.preventDefault();
			take(new File([text], PASTED_FILE_NAME, { type: "text/csv" }));
		};
		document.addEventListener("paste", listen);
		return () => document.removeEventListener("paste", listen);
	}, [scope, fromPage]);
}
