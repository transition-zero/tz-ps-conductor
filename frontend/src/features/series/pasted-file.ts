import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { type RefObject, useEffect, useRef } from "react";
import { holdsTimes, readSeriesTable, type TimeAxis } from "./fit";
import type { CellEdit } from "./series-draft";

export const PASTED_FILE_NAME = "clipboard.csv";

export const pastedFile = (text: string) =>
	new File([text], PASTED_FILE_NAME, { type: "text/csv" });

// A paste with a column of times is a series to read whole, not cells to write from the
// focused one.
export function isTimedPaste(text: string, axis: TimeAxis): boolean {
	const table = readSeriesTable(text);
	return "rows" in table && holdsTimes(table, axis);
}

// `shown` is undefined where a cell holds no valid value, so a paste repairs it; edits
// go only where the paste changes a cell, so the draft marks only those.
export function pastedEdits(
	component: string,
	pasted: readonly ExtendedFloat[],
	shown: readonly (ExtendedFloat | undefined)[],
): CellEdit[] {
	return pasted.flatMap((value, index) =>
		shown[index] === value ? [] : [{ component, index, text: String(value) }],
	);
}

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
