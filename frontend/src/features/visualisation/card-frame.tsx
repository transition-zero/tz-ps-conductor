import { useLingui } from "@lingui/react/macro";
import {
	type ComponentProps,
	type ReactNode,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import type { ResizeHandleAxis } from "react-grid-layout";
import { rowsFor, widthName } from "@/features/visualisation/grid";
import type { ChartCardCols } from "@/features/visualisation/model";
import { cn } from "@/lib/utils";

// While a card is resized its content lays out again once the card is this many pixels
// from the size it was last laid out at, or once the pointer rests this many ms.
const LAYOUT_STEP = 24;
const LAYOUT_REST = 100;

const EDGES: Record<ResizeHandleAxis, string> = {
	n: "-top-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize rounded-full",
	s: "-bottom-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize rounded-full",
	e: "top-1/2 -right-1 h-6 w-2 -translate-y-1/2 cursor-ew-resize rounded-full",
	w: "top-1/2 -left-1 h-6 w-2 -translate-y-1/2 cursor-ew-resize rounded-full",
	nw: "-top-1.5 -left-1.5 size-3 cursor-nwse-resize rounded-xs",
	ne: "-top-1.5 -right-1.5 size-3 cursor-nesw-resize rounded-xs",
	sw: "-bottom-1.5 -left-1.5 size-3 cursor-nesw-resize rounded-xs",
	se: "-right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-xs",
};

// The grid's drag code hands a handle the pointer handlers it listens with, so every
// other prop must reach the element.
export function CardFrameHandle({
	axis,
	className,
	...props
}: ComponentProps<"span"> & { axis: ResizeHandleAxis }) {
	return (
		<span
			{...props}
			aria-hidden
			data-resize={axis}
			className={cn(
				"absolute z-10 touch-none border border-brand bg-card opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100 group-[.resizing]/frame:opacity-100",
				EDGES[axis],
				className,
			)}
		/>
	);
}

export interface CardFrameProps {
	cols: ChartCardCols;
	/** The rows the card spans: its own, or for a card that sizes itself, those its content needs. */
	rows: number;
	sizing?: { cols: number; rows: number };
	/** The rows a card as tall as its content needs, each time they change. */
	onRows?: (rows: number) => void;
	/** Double-clicking the bottom edge. */
	onFit?: () => void;
	/** Where a card hands the grid its `onFit`, for the bottom edge it does not draw. */
	fits: Map<string, () => void>;
	id: string;
	/**
	 * The card is as tall as its content, in whole rows: its own rows are not read, and it
	 * has no top or bottom handle.
	 */
	fitHeight?: boolean;
	children: () => ReactNode;
}

export function CardFrame({
	cols,
	rows,
	sizing,
	onRows,
	onFit,
	fits,
	id,
	fitHeight = false,
	children,
}: CardFrameProps) {
	const { t, i18n } = useLingui();
	// Not drawn again per pointer move: during a resize only what measures its own size
	// lays out again, at the size `laid` gives it.
	const content = useMemo(() => children(), [children]);
	const [frame, setFrame] = useState<HTMLDivElement | null>(null);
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
	// A card as tall as its content takes the rows its text wraps to only on release.
	const holding = sizing !== undefined;
	useLayoutEffect(() => {
		if (fitHeight && !holding) onRows?.(fitted);
	}, [fitHeight, fitted, holding, onRows]);
	useLayoutEffect(() => {
		if (!onFit) return;
		fits.set(id, onFit);
		return () => {
			fits.delete(id);
		};
	}, [fits, id, onFit]);
	// The size the content is laid out at while the card is resized: the card's, once it is
	// a step away from the last one or the pointer rests. Between, the card clips it.
	const [live, setLive] = useState<{ width: number; height: number }>();
	const [laid, setLaid] = useState<{ width: number; height: number }>();
	const resizing = sizing !== undefined && !fitHeight;
	useLayoutEffect(() => {
		if (!resizing || frame === null) {
			setLive(undefined);
			return;
		}
		const measure = () =>
			setLive({ width: frame.clientWidth, height: frame.clientHeight });
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(frame);
		return () => observer.disconnect();
	}, [resizing, frame]);
	useLayoutEffect(() => {
		if (live === undefined) {
			setLaid(undefined);
			return;
		}
		setLaid((last) =>
			last === undefined ||
			Math.abs(last.width - live.width) >= LAYOUT_STEP ||
			Math.abs(last.height - live.height) >= LAYOUT_STEP
				? live
				: last,
		);
		const rest = setTimeout(() => setLaid(live), LAYOUT_REST);
		return () => clearTimeout(rest);
	}, [live]);
	return (
		<div
			ref={setFrame}
			className={cn(
				// A card as tall as its content keeps that height, under the whole rows it spans;
				// while resized it is clipped to them, as it takes new rows only on release.
				fitHeight && !holding ? "relative" : "relative size-full",
				holding && "overflow-hidden rounded-lg",
				resizing && "pointer-events-none select-none",
			)}
			data-fitted-rows={fitted}
			data-stored-cols={cols}
		>
			<div
				ref={fitHeight ? setBody : undefined}
				className={fitHeight ? undefined : laid ? "absolute" : "size-full"}
				style={
					fitHeight
						? undefined
						: laid
							? laid
							: // Off screen, the browser skips the card's style, layout and paint;
								// a card as tall as its content is measured, so it is never skipped.
								{ contentVisibility: "auto" }
				}
			>
				{content}
			</div>
			<div
				aria-hidden
				className={cn(
					"pointer-events-none absolute inset-0 rounded-lg ring-1 ring-brand opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100",
					sizing && "opacity-100",
				)}
			/>
			{sizing && (
				<div
					role="status"
					className="pointer-events-none absolute end-2 bottom-2 z-30 rounded-md bg-foreground px-2 py-1 font-medium text-background text-xs"
				>
					{fitHeight
						? sizing.cols === 12
							? t`Full width`
							: t`${widthName(i18n, sizing.cols as ChartCardCols)} wide`
						: sizing.cols === 12
							? t`Full width · ${sizing.rows} rows`
							: t`${widthName(i18n, sizing.cols as ChartCardCols)} wide · ${sizing.rows} rows`}
				</div>
			)}
		</div>
	);
}
