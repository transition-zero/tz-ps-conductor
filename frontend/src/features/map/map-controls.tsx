import { useLingui } from "@lingui/react/macro";
import type { RefObject } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import type { MapKind } from "@/features/map/constants";
import { MapLegend } from "@/features/map/map-legend";
import type { Network } from "@/features/map/network";
import { ShowOnMap } from "@/features/map/show-on-map";
import { useMapLayout } from "@/features/map/use-map-layout";
import { track } from "@/features/product-tips/track";
import { cn } from "@/lib/utils";
import {
	LocateFixedIcon,
	Maximize2Icon,
	Minimize2Icon,
	MinusIcon,
	PlusIcon,
} from "@/ui/icons";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const LAYOUT_ITEM = "h-7.5 px-3.5 text-foreground-secondary";

export function MapControls({
	network,
	split,
	full,
	hidden,
	trigger,
	container,
	onHiddenChange,
	onFull,
	onSplit,
}: {
	network: Network;
	split: boolean;
	full: boolean;
	hidden: ReadonlySet<MapKind>;
	trigger: RefObject<HTMLButtonElement | null>;
	container: RefObject<HTMLElement | null>;
	onHiddenChange: (hidden: ReadonlySet<MapKind>) => void;
	onFull: () => void;
	onSplit: () => void;
}) {
	const { t } = useLingui();
	return (
		<div className="absolute start-3 top-3 z-10 flex gap-2">
			<div className="rounded-xl border bg-raised p-1 shadow-float">
				<ToggleGroup
					aria-label={t`Layout`}
					className="h-9 rounded-lg"
					value={[split ? "split" : "map"]}
					onValueChange={([next]) => {
						if (next === undefined) return;
						track("panel_toggled", {
							panel: "map_table",
							open: next === "split" ? "yes" : "no",
						});
						useMapLayout.setState({ split: next === "split" });
						if (next === "split") onSplit();
					}}
				>
					<ToggleGroupItem
						value="map"
						title={t`Map only`}
						className={LAYOUT_ITEM}
					>
						{t`Map`}
					</ToggleGroupItem>
					<ToggleGroupItem
						value="split"
						title={t`Map above, table below`}
						className={LAYOUT_ITEM}
					>
						{t`Split`}
					</ToggleGroupItem>
				</ToggleGroup>
			</div>
			<div className="flex gap-1 rounded-xl border bg-raised p-1 shadow-float">
				<ShowOnMap
					hidden={hidden}
					onHiddenChange={onHiddenChange}
					container={container}
				/>
				<MapLegend network={network} hidden={hidden} container={container} />
				<TooltipButton
					ref={trigger}
					variant="ghost"
					size="icon-lg"
					label={full ? t`Exit full view` : t`Full view`}
					aria-label={t`Full view`}
					aria-pressed={full}
					side="bottom"
					container={container}
					className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
					onClick={onFull}
				>
					{full ? (
						<Minimize2Icon className="size-3.75" />
					) : (
						<Maximize2Icon className="size-3.75" />
					)}
				</TooltipButton>
			</div>
		</div>
	);
}

export function MapControlsZoom({
	inspecting,
	container,
	onZoomIn,
	onZoomOut,
	onFit,
}: {
	inspecting: boolean;
	container: RefObject<HTMLElement | null>;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onFit: () => void;
}) {
	const { t } = useLingui();
	return (
		<div
			className={cn(
				"pointer-events-none absolute top-3 z-10 flex items-start gap-2 transition-all ease-out-quint motion-reduce:transition-none",
				inspecting
					? "end-99 duration-450 @max-md:end-auto @max-md:start-3 @max-md:top-18 @max-md:z-30 @max-sm:hidden"
					: "end-3 duration-400",
			)}
		>
			<div className="pointer-events-auto flex flex-col gap-0.5 rounded-xl border bg-raised p-1 shadow-float">
				<TooltipButton
					variant="ghost"
					size="icon"
					className="text-muted-foreground"
					label={t`Zoom in`}
					side="left"
					container={container}
					onClick={onZoomIn}
				>
					<PlusIcon />
				</TooltipButton>
				<TooltipButton
					variant="ghost"
					size="icon"
					className="text-muted-foreground"
					label={t`Zoom out`}
					side="left"
					container={container}
					onClick={onZoomOut}
				>
					<MinusIcon />
				</TooltipButton>
				<TooltipButton
					variant="ghost"
					size="icon"
					className="text-muted-foreground"
					label={t`Fit to network`}
					side="left"
					container={container}
					onClick={onFit}
				>
					<LocateFixedIcon />
				</TooltipButton>
			</div>
		</div>
	);
}
