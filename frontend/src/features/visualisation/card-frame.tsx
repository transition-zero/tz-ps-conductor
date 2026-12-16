import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type ComponentProps,
	type ReactNode,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import type { ResizeHandleAxis } from "react-grid-layout";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import { widthName } from "@/features/visualisation/grid";
import type { ChartCardCols } from "@/features/visualisation/model";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";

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
	sizing?: { cols: number; rows: number };
	/** Double-clicking the bottom edge. */
	onFit?: () => void;
	/** Where a card hands the grid its `onFit`, for the bottom edge it does not draw. */
	fits: Map<string, () => void>;
	id: string;
	/** What a card that throws while drawing still shows, so it can be moved, edited or removed. */
	broken: {
		/** The card's settings: a change draws the card again. */
		card: unknown;
		title: string;
		handle: ReactNode;
		menu: ReactNode;
		onEdit?: () => void;
	};
	children: () => ReactNode;
}

// Not drawn again per pointer move: during a resize only what measures its own size
// lays out again, at the size `laid` gives it. Called here, under the boundary, so a
// throw while building the card is caught too.
function CardFrameContent({ children }: { children: () => ReactNode }) {
	return useMemo(() => children(), [children]);
}

export function CardFrame({
	cols,
	sizing,
	onFit,
	fits,
	id,
	broken,
	children,
}: CardFrameProps) {
	const { t, i18n } = useLingui();
	const [frame, setFrame] = useState<HTMLDivElement | null>(null);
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
	const resizing = sizing !== undefined;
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
				"relative size-full",
				resizing &&
					"pointer-events-none select-none overflow-hidden rounded-xl",
			)}
			data-stored-cols={cols}
		>
			<div
				className={laid ? "absolute" : "size-full"}
				// Off screen, the browser skips the card's style, layout and paint.
				style={laid ?? { contentVisibility: "auto" }}
			>
				<ErrorBoundary
					resetKey={broken.card}
					fallback={(error, reset) => (
						<section className="flex size-full min-w-0 flex-col rounded-lg bg-card">
							<header className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5 text-sm">
								{broken.handle}
								<h2 className="truncate font-medium">{broken.title}</h2>
								<div className="ms-auto flex shrink-0 items-center">
									{broken.menu}
								</div>
							</header>
							<ScrollArea
								className="min-h-0 flex-1"
								viewportClassName="*:flex *:min-h-full"
							>
								<ErrorBoundaryFallback
									title={t`This card could not be drawn`}
									hint={t`The other cards are fine. Try it again, change its settings, or remove it.`}
									error={error}
									onRetry={reset}
									className="h-auto flex-1"
								>
									{broken.onEdit && (
										<Button
											variant="outline"
											size="sm"
											onClick={() => broken.onEdit?.()}
										>
											{t`Customise`}
										</Button>
									)}
								</ErrorBoundaryFallback>
							</ScrollArea>
						</section>
					)}
				>
					<CardFrameContent>{children}</CardFrameContent>
				</ErrorBoundary>
			</div>
			<div
				aria-hidden
				className={cn(
					"pointer-events-none absolute inset-0 rounded-xl ring-1 ring-brand opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100",
					sizing && "opacity-100",
				)}
			/>
			{sizing && (
				<div
					role="status"
					className="pointer-events-none absolute end-2 bottom-2 z-30 rounded-md bg-foreground px-2 py-1 font-medium text-background text-xs"
				>
					{sizing.cols === 12
						? t`Full width · ${plural(sizing.rows, { one: "# row", other: "# rows" })}`
						: t`${widthName(i18n, sizing.cols as ChartCardCols)} wide · ${plural(sizing.rows, { one: "# row", other: "# rows" })}`}
				</div>
			)}
		</div>
	);
}
