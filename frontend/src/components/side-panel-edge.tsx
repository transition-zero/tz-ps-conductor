import { useLingui } from "@lingui/react/macro";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useRef,
	useState,
} from "react";
import {
	SIDE_PANEL_GRID_ROOM_PX,
	SIDE_PANEL_MIN_PX,
	useSidePanelWidths,
} from "@/hooks/use-side-panel-width";

const STEP_PX = 16;

export function SidePanelEdge({
	panel,
	initial,
}: {
	panel: string;
	initial: number;
}) {
	const { t } = useLingui();
	const saved = useSidePanelWidths((widths) => widths[panel]) ?? initial;
	// Unknown until the row is measured; jsdom never measures it.
	const [max, setMax] = useState<number>();
	const width = Math.max(
		SIDE_PANEL_MIN_PX,
		Math.min(saved, max ?? Number.POSITIVE_INFINITY),
	);
	const set = (next: number | undefined) =>
		useSidePanelWidths.setState({
			[panel]:
				next === undefined
					? undefined
					: Math.round(
							Math.max(
								SIDE_PANEL_MIN_PX,
								Math.min(next, max ?? Number.POSITIVE_INFINITY),
							),
						),
		});

	const observer = useRef<ResizeObserver>(undefined);
	const attach = useCallback((handle: HTMLHRElement | null) => {
		observer.current?.disconnect();
		const row = handle?.parentElement?.parentElement;
		if (!row) return;
		// The content box: the panel's percentage cap ignores the row's padding.
		observer.current = new ResizeObserver(([entry]) => {
			const room = entry?.contentRect.width ?? 0;
			setMax(
				room > 0
					? Math.max(SIDE_PANEL_MIN_PX, room - SIDE_PANEL_GRID_ROOM_PX)
					: undefined,
			);
		});
		observer.current.observe(row);
	}, []);

	const dragging = useRef<number>(undefined);
	const onPointerDown = (event: ReactPointerEvent<HTMLHRElement>) => {
		if (event.button !== 0 || dragging.current !== undefined) return;
		event.preventDefault();
		const handle = event.currentTarget;
		const { pointerId } = event;
		handle.setPointerCapture(pointerId);
		dragging.current = pointerId;
		const startX = event.clientX;
		const startWidth = handle.parentElement?.offsetWidth ?? width;
		const move = (moved: PointerEvent) => {
			if (moved.pointerId === pointerId)
				set(startWidth + (startX - moved.clientX));
		};
		const end = (ended: PointerEvent) => {
			if (ended.pointerId !== pointerId) return;
			dragging.current = undefined;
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

	return (
		<hr
			ref={attach}
			aria-orientation="vertical"
			aria-label={t`Resize panel`}
			aria-valuenow={width}
			aria-valuemin={SIDE_PANEL_MIN_PX}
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
}
