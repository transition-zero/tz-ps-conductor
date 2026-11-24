import { useMemo, useRef } from "react";
import { cellCoordFromEvent } from "./cell-range";

interface Click {
	rowIndex: number;
	colId: string;
	text: string;
	offset: number;
	at: number;
}

const FRESH_MS = 1000;

function caretAt(x: number, y: number) {
	if (document.caretPositionFromPoint !== undefined) {
		const position = document.caretPositionFromPoint(x, y);
		return position === null
			? undefined
			: { node: position.offsetNode, offset: position.offset };
	}
	const range = document.caretRangeFromPoint?.(x, y);
	return range == null
		? undefined
		: { node: range.startContainer, offset: range.startOffset };
}

// Where in a cell's rendered text a double-click landed, for the editor it opens.
export function useDoubleClickCaret() {
	const last = useRef<Click>(undefined);
	return useMemo(
		() => ({
			attach(element: HTMLElement | null) {
				if (element === null) {
					return;
				}
				const onDoubleClick = (event: MouseEvent) => {
					const coord = cellCoordFromEvent(event);
					const hit = caretAt(event.clientX, event.clientY);
					last.current =
						coord === undefined ||
						hit === undefined ||
						hit.node.nodeType !== Node.TEXT_NODE
							? undefined
							: {
									...coord,
									text: hit.node.textContent ?? "",
									offset: hit.offset,
									at: Date.now(),
								};
				};
				const forget = () => {
					last.current = undefined;
				};
				element.addEventListener("dblclick", onDoubleClick, true);
				element.addEventListener("keydown", forget, true);
				return () => {
					element.removeEventListener("dblclick", onDoubleClick, true);
					element.removeEventListener("keydown", forget, true);
				};
			},
			// Maps the click's character to `text`, which an editor may show differently
			// from the cell (a formatted number), by position along the cell's text.
			caretIn(
				rowIndex: number | null,
				colId: string,
			): ((text: string) => number) | undefined {
				const click = last.current;
				if (
					click === undefined ||
					click.rowIndex !== rowIndex ||
					click.colId !== colId ||
					Date.now() - click.at > FRESH_MS
				) {
					return undefined;
				}
				return (text) =>
					click.text === text
						? click.offset
						: Math.round((click.offset / click.text.length) * text.length);
			},
		}),
		[],
	);
}
