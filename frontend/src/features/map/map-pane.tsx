import { useLingui } from "@lingui/react/macro";
import { type ReactNode, type RefObject, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { inGridPopup } from "@/components/data-grid";
import { PopupContainer } from "@/components/popup-container";
import { inPlaceDialogClass } from "@/features/drafts/use-save-shortcut";
import { useInspector } from "@/features/inspector/use-inspector";
import { MAP_MIN_PX, TABLE_MAX, TABLE_PX } from "@/features/map/constants";
import { useMapLayout } from "@/features/map/use-map-layout";
import { settleTable } from "@/features/map/utils";
import { trackSettled } from "@/features/product-tips/track-settled";
import { FullViewBar } from "@/features/shell/full-view-bar";
import { trapTab } from "@/lib/trap-tab";
import { cn } from "@/lib/utils";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";
import { useToastContainer } from "@/ui/toast";

const resized = (reset: boolean) =>
	trackSettled("panel_resized", {
		panel: "map_table",
		reset: reset ? "yes" : "no",
	});

export function MapPane({
	project,
	name,
	full,
	split,
	menuOpen,
	section,
	attachPane,
	table,
	children,
	onExitFull,
}: {
	project: string;
	name: string;
	full: boolean;
	split: boolean;
	menuOpen: boolean;
	section: RefObject<HTMLElement | null>;
	attachPane: (element: HTMLDivElement | null) => void;
	table: (open: boolean) => ReactNode;
	children: ReactNode;
	onExitFull: (via: "exit_bar" | "escape") => void;
}) {
	const { t } = useLingui();
	const height = useMapLayout((state) => state.height);
	const mapPanel = useRef<PanelImperativeHandle | null>(null);
	const tablePanel = useRef<PanelImperativeHandle | null>(null);
	useToastContainer(full ? section : undefined);
	return (
		<section
			ref={section}
			tabIndex={-1}
			{...(full && { role: "dialog", "aria-modal": true })}
			aria-label={full ? t`Map, full view` : t`Network map`}
			onKeyDown={(event) => {
				// The solver log closes on Escape from its own document listener, which runs
				// after this one.
				if (
					event.key === "Escape" &&
					!menuOpen &&
					!inGridPopup(event.target) &&
					event.currentTarget.querySelector("[data-solver-log]") === null
				) {
					const open = useInspector.getState().target;
					if (open) open.onClose();
					else if (full) onExitFull("escape");
				}
				if (full && event.key === "Tab") trapTab(event.currentTarget, event);
			}}
			className={cn(
				"flex flex-1 flex-col bg-background outline-none",
				full && ["fixed inset-0 z-50", inPlaceDialogClass],
			)}
		>
			{full && (
				<FullViewBar
					project={project}
					name={name}
					tab={t`Map`}
					container={section}
					onExit={() => onExitFull("exit_bar")}
				/>
			)}
			<PopupContainer value={full ? section : undefined}>
				<ResizablePanelGroup
					orientation="vertical"
					className={cn("min-h-0 flex-1", full && "border-t")}
					onLayoutChanged={(layout, meta) => {
						const map = mapPanel.current?.getSize();
						const table = tablePanel.current?.getSize();
						const share = layout["table-pane"];
						if (
							!meta.isUserInteraction ||
							!map ||
							!table ||
							share === undefined
						)
							return;
						const settled = settleTable(
							(share / 100) * (map.inPixels + table.inPixels),
						);
						if (settled.split === false) {
							tablePanel.current?.resize(TABLE_PX.default);
							section.current?.focus();
						}
						useMapLayout.setState(settled);
						resized(false);
					}}
				>
					<ResizablePanel
						id="map-pane"
						panelRef={mapPanel}
						minSize={MAP_MIN_PX}
						className="flex"
						// The library's inline overflow: auto beats a class. A tooltip
						// sticking out would add a scrollbar that resizes the map under
						// the pointer, which ends the hover and removes the tooltip.
						style={{ overflow: "hidden" }}
					>
						<div ref={attachPane} className="@container relative flex-1">
							{children}
						</div>
					</ResizablePanel>
					{split && (
						<>
							<ResizableHandle
								withHandle
								className="*:h-9 *:bg-border-strong"
								aria-label={t`Resize table`}
								title={t`Drag to resize · double-click to reset`}
								disableDoubleClick
								onDoubleClick={() => {
									tablePanel.current?.resize(TABLE_PX.default);
									useMapLayout.setState({ height: TABLE_PX.default });
									resized(true);
								}}
							/>
							<ResizablePanel
								id="table-pane"
								panelRef={tablePanel}
								defaultSize={height}
								minSize={TABLE_PX.min}
								maxSize={TABLE_MAX}
								groupResizeBehavior="preserve-pixel-size"
								className="flex flex-col"
							>
								{table(true)}
							</ResizablePanel>
						</>
					)}
				</ResizablePanelGroup>
				{!split && (
					<div className="relative flex shrink-0 flex-col">
						<hr
							aria-orientation="horizontal"
							aria-label={t`Resize table`}
							title={t`Drag to resize · double-click to reset`}
							className="absolute inset-x-0 -top-2 z-10 m-0 flex h-4 cursor-row-resize touch-none items-center justify-center border-0 after:h-1 after:w-9 after:rounded-full after:bg-border-strong"
							onDoubleClick={() => {
								useMapLayout.setState({ height: TABLE_PX.default });
								resized(true);
							}}
							onPointerDown={(event) => {
								event.preventDefault();
								const from =
									event.clientY +
									(event.currentTarget.parentElement?.offsetHeight ?? 0);
								const { pointerId } = event;
								const move = (next: PointerEvent) => {
									if (next.pointerId !== pointerId) return;
									const px = from - next.clientY;
									if (useMapLayout.getState().split)
										tablePanel.current?.resize(px);
									else if (px > TABLE_PX.min)
										useMapLayout.setState({
											split: true,
											height: Math.round(px),
										});
								};
								const end = (last: PointerEvent) => {
									if (last.pointerId !== pointerId) return;
									window.removeEventListener("pointermove", move);
									window.removeEventListener("pointerup", end);
									window.removeEventListener("pointercancel", end);
									if (!useMapLayout.getState().split) return;
									const settled = settleTable(from - last.clientY);
									if (settled.split === false) section.current?.focus();
									useMapLayout.setState(settled);
									resized(false);
								};
								window.addEventListener("pointermove", move);
								window.addEventListener("pointerup", end);
								window.addEventListener("pointercancel", end);
							}}
						/>
						{table(false)}
					</div>
				)}
			</PopupContainer>
		</section>
	);
}
