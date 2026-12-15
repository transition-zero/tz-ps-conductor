import { useLingui } from "@lingui/react/macro";
import { type ReactNode, type RefObject, useId, useRef } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import type { MapKind } from "@/features/map/constants";
import { StoreGlyph } from "@/features/map/store-glyph";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { LayersIcon } from "@/ui/icons";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

export function ShowOnMap({
	hidden,
	onHiddenChange,
	container,
}: {
	hidden: ReadonlySet<MapKind>;
	onHiddenChange: (hidden: ReadonlySet<MapKind>) => void;
	container: RefObject<HTMLElement | null>;
}) {
	const { t } = useLingui();
	const id = useId();
	const glyph = (name: string) => (
		<ComponentGlyph glyph={name} className="size-3" />
	);
	const store = <StoreGlyph className="size-3" />;
	// Sent as the menu closes, for the last layer changed: Userpilot drops an event sent
	// while another of its name waits. Reset names no one layer.
	const changed = useRef<{ kind: MapKind; shown: boolean } | null>(null);
	const change = (next: ReadonlySet<MapKind>, kind: MapKind | null) => {
		changed.current = kind === null ? null : { kind, shown: !next.has(kind) };
		onHiddenChange(next);
	};
	const rows: [MapKind, string, ReactNode][] = [
		["buses", typeLabel("buses"), glyph("node")],
		["lines", typeLabel("lines"), glyph("line")],
		["links", typeLabel("links"), glyph("link")],
		["transformers", typeLabel("transformers"), glyph("transformer")],
		["generators", typeLabel("generators"), glyph("generator")],
		["loads", typeLabel("loads"), glyph("load")],
		["storage_units", typeLabel("storage_units"), glyph("storage_unit")],
		["stores", typeLabel("stores"), store],
		["names", t`Bus names`, glyph("node")],
	];
	return (
		<Popover
			onOpenChange={(open) => {
				const last = changed.current;
				changed.current = null;
				if (open || last === null) return;
				track("map_layers_changed", {
					layer: last.kind === "names" ? "bus_names" : last.kind,
					shown: last.shown ? "yes" : "no",
				});
			}}
		>
			<PopoverTrigger
				render={
					<TooltipButton
						variant="ghost"
						size="icon-lg"
						className="text-muted-foreground"
						label={t`Show on map`}
						side="bottom"
						container={container}
					/>
				}
			>
				<LayersIcon className="size-3.75" />
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="start"
				sideOffset={8}
				collisionAvoidance={{ side: "none" }}
				className="w-56 gap-0 overflow-hidden"
			>
				<div className="flex h-8 items-center justify-between gap-3 px-2">
					<PopoverTitle>{t`Show on the map`}</PopoverTitle>
					{hidden.size > 0 && (
						<Button
							variant="ghost"
							size="xs"
							className="text-muted-foreground"
							onClick={() => change(new Set(), null)}
						>
							{t`Reset`}
						</Button>
					)}
				</div>
				<ScrollArea className="flex min-h-0 flex-col">
					{rows.map(([kind, label, icon]) => (
						<div
							key={kind}
							className="group/kind flex h-8 items-center gap-2 rounded-md px-2 hover:bg-accent"
						>
							<label
								htmlFor={`${id}-${kind}`}
								className="flex flex-1 items-center gap-2.5 text-foreground-secondary"
							>
								<Checkbox
									id={`${id}-${kind}`}
									checked={!hidden.has(kind)}
									onCheckedChange={(shown) => {
										const next = new Set(hidden);
										if (shown) next.delete(kind);
										else next.add(kind);
										change(next, kind);
									}}
								/>
								{icon}
								{label}
							</label>
							<Button
								variant="ghost"
								size="xs"
								aria-label={t`Only ${label}`}
								className="text-muted-foreground opacity-0 group-hover/kind:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
								onClick={() =>
									change(
										new Set(
											rows
												.map(([other]) => other)
												.filter((other) => other !== kind),
										),
										kind,
									)
								}
							>
								{t`Only`}
							</Button>
						</div>
					))}
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
