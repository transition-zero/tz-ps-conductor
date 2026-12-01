import { useLingui } from "@lingui/react/macro";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useRef,
	useState,
} from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

const MIN_PX = 320;
// What the panel leaves its row for the grid beside it, and the gap between them.
const GRID_ROOM_PX = 396;
const STEP_PX = 16;

const useSidePanelWidths = create<Record<string, number | undefined>>()(
	persist(() => ({}), { name: "conductor:side-panel-width" }),
);

/**
 * A docked side panel's width, kept per `panel` across visits and never more than its
 * row leaves beside the grid. Spread `style` on the panel, give it
 * `md:w-(--side-panel-width)` and `relative`, and render `handle` in it.
 */
export function useSidePanelWidth(panel: string, initial: number) {
	const { t } = useLingui();
	const saved = useSidePanelWidths((widths) => widths[panel]) ?? initial;
	// Unknown until the row is measured; jsdom never measures it.
	const [max, setMax] = useState<number>();
	const width = max === undefined ? saved : Math.min(saved, max);
	const set = (next: number | undefined) =>
		useSidePanelWidths.setState({
			[panel]:
				next === undefined
					? undefined
					: Math.round(Math.min(Math.max(next, MIN_PX), max ?? next)),
		});

	const observer = useRef<ResizeObserver>(undefined);
	const attach = useCallback((handle: HTMLHRElement | null) => {
		observer.current?.disconnect();
		const row = handle?.parentElement?.parentElement;
		if (!row) return;
		observer.current = new ResizeObserver(() =>
			setMax(
				row.clientWidth > 0
					? Math.max(MIN_PX, row.clientWidth - GRID_ROOM_PX)
					: undefined,
			),
		);
		observer.current.observe(row);
	}, []);

	const onPointerDown = (event: ReactPointerEvent<HTMLHRElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const handle = event.currentTarget;
		const { pointerId } = event;
		handle.setPointerCapture(pointerId);
		const startX = event.clientX;
		const startWidth = handle.parentElement?.offsetWidth ?? width;
		const move = (moved: PointerEvent) => {
			if (moved.pointerId === pointerId)
				set(startWidth + (startX - moved.clientX));
		};
		const end = (ended: PointerEvent) => {
			if (ended.pointerId !== pointerId) return;
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
			handle.removeEventListener("lostpointercapture", end);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
		handle.addEventListener("lostpointercapture", end);
	};

	const handle = (
		<hr
			ref={attach}
			aria-orientation="vertical"
			aria-label={t`Resize panel`}
			aria-valuenow={width}
			aria-valuemin={MIN_PX}
			aria-valuemax={max}
			tabIndex={0}
			title={t`Drag to resize · double-click to reset`}
			onPointerDown={onPointerDown}
			onDoubleClick={() => set(undefined)}
			onKeyDown={(event) => {
				const by =
					event.key === "ArrowLeft"
						? STEP_PX
						: event.key === "ArrowRight"
							? -STEP_PX
							: undefined;
				if (event.key === "Home") set(undefined);
				else if (by !== undefined) set(width + by);
				else return;
				event.preventDefault();
			}}
			className="absolute inset-y-0 start-0 z-10 m-0 hidden h-auto w-1.5 cursor-col-resize touch-none border-0 outline-none transition-colors hover:bg-brand-line focus-visible:bg-brand-line md:block"
		/>
	);
	return {
		style: {
			"--side-panel-width": `min(${saved}px, max(${MIN_PX}px, calc(100% - ${GRID_ROOM_PX}px)))`,
		} as CSSProperties,
		handle,
	};
}
