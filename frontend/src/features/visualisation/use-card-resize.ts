import {
	type PointerEvent as ReactPointerEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { snapCols, snapRows } from "@/features/visualisation/grid";
import type { ChartCardCols } from "@/features/visualisation/model";

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface CardResize {
	edge: ResizeEdge;
	/** The card's size as the pointer has it, in pixels. */
	width: number;
	height: number;
	/** The size it snaps to on release. */
	cols: ChartCardCols;
	rows: number;
	/** Where the pointer is, in the viewport. */
	x: number;
	y: number;
}

/**
 * Resizes a card by its edges and corners. A card's place comes from its order, so every
 * edge changes its size only; while a left or top one is dragged the card is drawn from
 * its right or bottom edge, and a left one stops at the grid's left edge.
 * `onResize` is called once, on release, and only for a new size; Escape, a cancelled
 * pointer or a lost pointer capture puts the card back. One pointer resizes at a time.
 */
export function useCardResize({
	card,
	grid,
	leastRows,
	leastCols = 3,
	fixedRows = false,
	onResize,
}: {
	card: () => HTMLElement | null;
	grid: () => HTMLElement | null;
	leastRows: number;
	/** The narrowest width the card takes, in twelfths. */
	leastCols?: ChartCardCols;
	/** Whether the card's height is its content's, so a drag changes its width only. */
	fixedRows?: boolean;
	onResize: (cols: ChartCardCols, rows: number) => void;
}) {
	const [resize, setResize] = useState<CardResize>();
	const start = useRef<{
		edge: ResizeEdge;
		x: number;
		y: number;
		width: number;
		height: number;
		cols: ChartCardCols;
		rows: number;
		/** How far the card may reach leftwards from its right edge, for a left edge. */
		room: number;
		target: Element;
		pointer: number;
	}>(undefined);

	const latest = useRef<CardResize>(undefined);
	const show = (next: CardResize | undefined) => {
		latest.current = next;
		setResize(next);
	};

	const end = (keep: boolean) => {
		const from = start.current;
		const now = latest.current;
		start.current = undefined;
		show(undefined);
		if (from?.target.hasPointerCapture?.(from.pointer))
			from.target.releasePointerCapture(from.pointer);
		if (
			keep &&
			now &&
			from &&
			(now.cols !== from.cols || now.rows !== from.rows)
		)
			onResize(now.cols, now.rows);
	};

	useEffect(() => {
		if (resize === undefined) return;
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			end(false);
		};
		window.addEventListener("keydown", onEscape, true);
		return () => window.removeEventListener("keydown", onEscape, true);
	});

	const mine = ({ pointerId }: ReactPointerEvent<HTMLElement>) =>
		start.current?.pointer === pointerId ? start.current : undefined;

	const follow = (event: ReactPointerEvent<HTMLElement>) => {
		const from = mine(event);
		const width = grid()?.clientWidth;
		if (from === undefined || width === undefined) return;
		const dx = event.clientX - from.x;
		const dy = event.clientY - from.y;
		const sideways = from.edge.includes("e")
			? dx
			: from.edge.includes("w")
				? -dx
				: 0;
		const down = fixedRows
			? 0
			: from.edge.startsWith("s")
				? dy
				: from.edge.startsWith("n")
					? -dy
					: 0;
		const room = Math.min(width, from.room);
		const next = {
			width: Math.min(room, Math.max(0, from.width + sideways)),
			height: Math.max(0, from.height + down),
		};
		// A card drawn wider than it is saved keeps its saved width until the drag
		// reaches another.
		const snap = (drawn: number) =>
			Math.max(leastCols, snapCols(drawn, width, room)) as ChartCardCols;
		const snapped = snap(next.width);
		show({
			edge: from.edge,
			...next,
			cols: snapped === snap(from.width) ? from.cols : snapped,
			rows:
				fixedRows || from.edge === "e" || from.edge === "w"
					? from.rows
					: snapRows(next.height, leastRows),
			x: event.clientX,
			y: event.clientY,
		});
	};

	const handle = (edge: ResizeEdge, cols: ChartCardCols, rows: number) => ({
		onPointerDown(event: ReactPointerEvent<HTMLElement>) {
			const box = card()?.getBoundingClientRect();
			if (event.button !== 0 || box === undefined || start.current) return;
			event.preventDefault();
			event.stopPropagation();
			event.currentTarget.setPointerCapture?.(event.pointerId);
			start.current = {
				edge,
				x: event.clientX,
				y: event.clientY,
				width: box.width,
				height: box.height,
				cols,
				rows,
				room: edge.includes("w")
					? box.right - (grid()?.getBoundingClientRect().left ?? 0)
					: Number.POSITIVE_INFINITY,
				target: event.currentTarget,
				pointer: event.pointerId,
			};
			show({
				edge,
				width: box.width,
				height: box.height,
				cols,
				rows,
				x: event.clientX,
				y: event.clientY,
			});
		},
		onPointerMove(event: ReactPointerEvent<HTMLElement>) {
			follow(event);
		},
		onPointerUp(event: ReactPointerEvent<HTMLElement>) {
			// A quick release can land past the last pointermove the browser delivered.
			if (!mine(event)) return;
			follow(event);
			end(true);
		},
		onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
			if (mine(event)) end(false);
		},
		// The handle unmounted or its capture was taken: no pointerup will reach it.
		onLostPointerCapture(event: ReactPointerEvent<HTMLElement>) {
			if (mine(event)) end(false);
		},
	});

	return { resize, handle };
}
