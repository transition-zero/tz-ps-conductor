import { useLingui } from "@lingui/react/macro";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

const MIN_PX = 320;
// Of the window, so the table beside the panel stays usable.
const MAX_SHARE = 0.6;
const STEP_PX = 16;

const useSidePanelWidths = create<Record<string, number>>()(
	persist(() => ({}), { name: "conductor:side-panel-width" }),
);

const clamp = (width: number) =>
	Math.round(Math.min(Math.max(width, MIN_PX), window.innerWidth * MAX_SHARE));

/**
 * A docked side panel's width, kept per `panel` across visits. Spread `style` on the
 * panel, give it `md:w-(--side-panel-width)` and `relative`, and render `handle` in it.
 */
export function useSidePanelWidth(panel: string, initial: number) {
	const { t } = useLingui();
	const width = useSidePanelWidths((widths) => widths[panel]) ?? initial;
	const set = (next: number | undefined) =>
		useSidePanelWidths.setState({
			[panel]: next === undefined ? undefined : clamp(next),
		} as Record<string, number>);

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		const startX = event.clientX;
		const startWidth = handle.parentElement?.offsetWidth ?? width;
		const move = (moved: PointerEvent) =>
			set(startWidth + (startX - moved.clientX));
		const end = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
	};

	const handle = (
		// biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or be dragged
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={t`Resize panel`}
			aria-valuenow={width}
			aria-valuemin={MIN_PX}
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
			className="absolute inset-y-0 start-0 z-10 hidden w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-brand-line focus-visible:bg-brand-line md:block"
		/>
	);
	return {
		style: { "--side-panel-width": `${width}px` } as CSSProperties,
		handle,
	};
}
