import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSidePanelWidths } from "@/hooks/use-side-panel-width";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";

const GRID_MIN_PX = 384;
const PANEL_MIN_PX = 320;

/**
 * The grid with its side panel beside it, resizable on a wide window and stacked below
 * it otherwise. `panelKey` names the width kept across visits.
 */
export function GridBesidePanel({
	grid,
	panel,
	panelKey,
	initial,
	onResized,
}: {
	grid: ReactNode;
	panel: ReactNode;
	panelKey: string;
	initial: number;
	// Once a drag ends, or a double-click resets the width.
	onResized?: (reset: boolean) => void;
}) {
	const { t } = useLingui();
	const wide = useMediaQuery("(min-width: 48rem)");
	const saved = useSidePanelWidths((widths) => widths[panelKey]) ?? initial;
	const gridPanel = useRef<PanelImperativeHandle | null>(null);
	const sidePanel = useRef<PanelImperativeHandle | null>(null);
	const sideId = `side-${panelKey}`;
	if (!wide)
		return (
			<div className="flex min-h-0 flex-1 flex-col gap-3">
				{grid}
				{panel}
			</div>
		);
	return (
		<ResizablePanelGroup
			orientation="horizontal"
			className="min-h-0 flex-1"
			onLayoutChanged={(layout, meta) => {
				const share = layout[sideId];
				const gridSize = gridPanel.current?.getSize();
				const sideSize = sidePanel.current?.getSize();
				if (!meta.isUserInteraction || share === undefined) return;
				if (!gridSize || !sideSize) return;
				useSidePanelWidths.setState({
					[panelKey]: Math.round(
						(share / 100) * (gridSize.inPixels + sideSize.inPixels),
					),
				});
				onResized?.(false);
			}}
		>
			<ResizablePanel
				id="grid-pane"
				panelRef={gridPanel}
				minSize={GRID_MIN_PX}
				className="flex min-w-0"
				// The library's inline overflow: auto beats a class, and the cards scroll their
				// own content.
				style={{ overflow: "hidden" }}
			>
				{grid}
			</ResizablePanel>
			{panel && (
				<>
					<ResizableHandle
						withHandle
						aria-label={t`Resize panel`}
						title={t`Drag to resize · double-click to reset`}
						disableDoubleClick
						onDoubleClick={() => {
							sidePanel.current?.resize(initial);
							useSidePanelWidths.setState({ [panelKey]: undefined });
							onResized?.(true);
						}}
						className="w-3 bg-transparent"
					/>
					<ResizablePanel
						id={sideId}
						panelRef={sidePanel}
						defaultSize={saved}
						minSize={PANEL_MIN_PX}
						groupResizeBehavior="preserve-pixel-size"
						className="flex min-w-0"
						style={{ overflow: "hidden" }}
					>
						{panel}
					</ResizablePanel>
				</>
			)}
		</ResizablePanelGroup>
	);
}
