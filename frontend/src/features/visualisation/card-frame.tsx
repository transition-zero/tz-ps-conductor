import { useSortable } from "@dnd-kit/react/sortable";
import { useLingui } from "@lingui/react/macro";
import {
	type ReactNode,
	type Ref,
	useCallback,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { CARD_GAP, CARD_ROW } from "@/features/visualisation/constants";
import {
	cardHeight,
	cardWidth,
	rowsFor,
	widthName,
} from "@/features/visualisation/grid";
import type { ChartCardCols } from "@/features/visualisation/model";
import {
	type ResizeEdge,
	useCardResize,
} from "@/features/visualisation/use-card-resize";
import { cn } from "@/lib/utils";

// While a card is resized its content lays out again once the card is this many pixels
// from the size it was last laid out at, or once the pointer rests this many ms.
const LAYOUT_STEP = 24;
const LAYOUT_REST = 100;

const EDGES: readonly { edge: ResizeEdge; className: string }[] = [
	{
		edge: "n",
		className:
			"-top-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize rounded-full",
	},
	{
		edge: "s",
		className:
			"-bottom-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize rounded-full",
	},
	{
		edge: "e",
		className:
			"top-1/2 -right-1 h-6 w-2 -translate-y-1/2 cursor-ew-resize rounded-full",
	},
	{
		edge: "w",
		className:
			"top-1/2 -left-1 h-6 w-2 -translate-y-1/2 cursor-ew-resize rounded-full",
	},
	{
		edge: "nw",
		className: "-top-1.5 -left-1.5 size-3 cursor-nwse-resize rounded-xs",
	},
	{
		edge: "ne",
		className: "-top-1.5 -right-1.5 size-3 cursor-nesw-resize rounded-xs",
	},
	{
		edge: "sw",
		className: "-bottom-1.5 -left-1.5 size-3 cursor-nesw-resize rounded-xs",
	},
	{
		edge: "se",
		className: "-right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-xs",
	},
];

export interface CardFrameProps {
	id: string;
	index: number;
	cols: ChartCardCols;
	/** The rows the card spans: its own, or for a card that sizes itself, those its content needs. */
	rows: number;
	/** The width the window draws the card at. */
	drawn: ChartCardCols;
	leastRows: number;
	/** The narrowest width the card takes, in twelfths. */
	leastCols?: ChartCardCols;
	grid: () => HTMLElement | null;
	onResize: (cols: ChartCardCols, rows: number) => void;
	/** Double-clicking the bottom edge. */
	onFit?: () => void;
	/**
	 * The card is as tall as its content, in whole rows: its own rows are not read, and it
	 * has no top or bottom handle.
	 */
	fitHeight?: boolean;
	children: (handleRef: Ref<HTMLElement>) => ReactNode;
}

/** A card's place in the grid: its size, its handles, and its slot while it is dragged. */
export function CardFrame({
	id,
	index,
	cols,
	rows,
	drawn,
	leastRows,
	leastCols,
	grid,
	onResize,
	onFit,
	fitHeight = false,
	children,
}: CardFrameProps) {
	const { t, i18n } = useLingui();
	const element = useRef<HTMLDivElement | null>(null);
	const { ref, handleRef, isDragging } = useSortable({ id, index });
	const { resize, handle } = useCardResize({
		card: () => element.current,
		grid,
		leastRows,
		leastCols,
		fixedRows: fitHeight,
		onResize,
	});
	const area = grid();
	const columns = area ? (area.clientWidth - 11 * CARD_GAP) / 12 : 0;
	const anchor = resize && {
		...(resize.edge.includes("w") ? { right: 0 } : { left: 0 }),
		...(resize.edge.startsWith("n") ? { bottom: 0 } : { top: 0 }),
	};
	const setElement = useCallback(
		(node: HTMLDivElement | null) => {
			element.current = node;
			ref(node);
		},
		[ref],
	);
	// Not drawn again per pointer move: during a resize only what measures its own size
	// lays out again, at the size `laid` gives it.
	const content = useMemo(() => children(handleRef), [children, handleRef]);
	// The size the content is laid out at while the card is resized: the card's, once it is
	// a step away from the last one or the pointer rests. Between, the card clips it.
	const [laid, setLaid] = useState<{ width: number; height: number }>();
	const [body, setBody] = useState<HTMLDivElement | null>(null);
	const [measured, setMeasured] = useState<number>();
	useLayoutEffect(() => {
		if (!fitHeight || body === null) return;
		const measure = () => setMeasured(body.offsetHeight || undefined);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(body);
		return () => observer.disconnect();
	}, [fitHeight, body]);
	const fitted = fitHeight && measured ? rowsFor(measured, 1) : rows;
	// The others move only on release, so the rows reserved hold while the card is resized.
	const [held, setHeld] = useState(fitted);
	if (!resize && held !== fitted) setHeld(fitted);
	const spanned = resize ? held : fitted;
	const liveWidth = resize?.width;
	const liveHeight = resize?.height;
	useLayoutEffect(() => {
		if (liveWidth === undefined || liveHeight === undefined) {
			setLaid(undefined);
			return;
		}
		const now = { width: liveWidth, height: liveHeight };
		setLaid((last) =>
			last === undefined ||
			Math.abs(last.width - now.width) >= LAYOUT_STEP ||
			Math.abs(last.height - now.height) >= LAYOUT_STEP
				? now
				: last,
		);
		const rest = setTimeout(() => setLaid(now), LAYOUT_REST);
		return () => clearTimeout(rest);
	}, [liveWidth, liveHeight]);
	return (
		<div
			ref={setElement}
			data-chart-id={id}
			data-cols={cols}
			data-rows={rows}
			className="group/frame relative min-w-0"
			style={{ gridColumn: `span ${drawn}`, gridRow: `span ${spanned}` }}
		>
			{/* The card follows the pointer above its place, so the others move only on release.
			A card as tall as its content keeps that height, under the whole rows it spans. */}
			<div
				className={
					resize
						? "absolute z-20"
						: fitHeight
							? "relative"
							: "relative size-full"
				}
				style={
					resize && {
						...anchor,
						width: resize.width,
						height: fitHeight ? undefined : resize.height,
					}
				}
			>
				<div
					className={cn(
						"size-full",
						isDragging && "invisible",
						resize && "pointer-events-none select-none",
						// A card as tall as its content lays out with the card; any other is
						// clipped to it between layouts.
						resize &&
							!fitHeight &&
							"absolute inset-0 overflow-hidden rounded-lg",
					)}
				>
					<div
						ref={fitHeight ? setBody : undefined}
						className={
							fitHeight ? undefined : resize ? "absolute" : "size-full"
						}
						style={
							fitHeight
								? undefined
								: resize && laid
									? { ...anchor, ...laid }
									: // Off screen, the browser skips the card's style, layout and paint;
										// a card as tall as its content is measured, so it is never skipped.
										{ contentVisibility: "auto" }
						}
					>
						{content}
					</div>
				</div>
				{isDragging && (
					<div
						data-drag-slot
						className="absolute inset-0 rounded-lg border-2 border-brand border-dashed bg-brand/6"
					/>
				)}
				{!isDragging && (
					<div
						aria-hidden
						className={cn(
							"pointer-events-none absolute inset-0 rounded-lg ring-1 ring-brand opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100",
							resize && "opacity-100",
						)}
					/>
				)}
				{resize && fitHeight && area && (
					<div
						className="pointer-events-none absolute z-30 rounded-lg border-2 border-brand border-dashed"
						style={{
							...anchor,
							bottom: 0,
							width: cardWidth(resize.cols, area.clientWidth),
						}}
					/>
				)}
				{!isDragging &&
					EDGES.filter(
						({ edge }) => !fitHeight || (edge !== "n" && edge !== "s"),
					).map(({ edge, className }) => (
						<button
							type="button"
							tabIndex={-1}
							key={edge}
							aria-hidden
							data-resize={edge}
							className={cn(
								"absolute z-10 touch-none border border-brand bg-card opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100",
								resize && "opacity-100",
								className,
								fitHeight && "cursor-ew-resize",
							)}
							{...handle(edge, cols, rows)}
							onDoubleClick={edge === "s" ? onFit : undefined}
						/>
					))}
			</div>
			{resize && area && (
				<>
					{!fitHeight && (
						<div
							className="pointer-events-none absolute z-30 rounded-lg border-2 border-brand border-dashed"
							style={{
								...anchor,
								width: cardWidth(resize.cols, area.clientWidth),
								height: cardHeight(resize.rows),
							}}
						/>
					)}
					{createPortal(
						<div
							aria-hidden
							data-grid-guides
							className="pointer-events-none absolute inset-0 -z-10 opacity-60"
							style={{
								backgroundImage: [
									`repeating-linear-gradient(to right, var(--color-brand-soft) 0 ${columns}px, transparent ${columns}px ${columns + CARD_GAP}px)`,
									`repeating-linear-gradient(to bottom, transparent 0 ${CARD_ROW}px, var(--color-background) ${CARD_ROW}px ${CARD_ROW + CARD_GAP}px)`,
								].join(", "),
								backgroundBlendMode: "normal",
							}}
						/>,
						area,
					)}
					{createPortal(
						<div
							role="status"
							className="pointer-events-none fixed z-50 rounded-md bg-foreground px-2 py-1 font-medium text-background text-xs"
							style={{ left: resize.x + 14, top: resize.y + 14 }}
						>
							{fitHeight
								? resize.cols === 12
									? t`Full width`
									: t`${widthName(i18n, resize.cols)} wide`
								: resize.cols === 12
									? t`Full width · ${resize.rows} rows`
									: t`${widthName(i18n, resize.cols)} wide · ${resize.rows} rows`}
						</div>,
						document.body,
					)}
				</>
			)}
		</div>
	);
}
