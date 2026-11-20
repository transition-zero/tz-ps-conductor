import { useLingui } from "@lingui/react/macro";
import { type RefObject, useId } from "react";
import type { MapKind } from "@/features/map/constants";
import { MAP_TYPE_GLYPH } from "@/features/map/constants";
import { StoreGlyph } from "@/features/map/store-glyph";
import { ComponentGlyph } from "@/features/networks/component-glyph";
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
	const rows: [MapKind, string, string | null][] = [
		["buses", t`Buses`, MAP_TYPE_GLYPH.buses],
		["lines", t`Lines`, MAP_TYPE_GLYPH.lines],
		["links", t`Links`, MAP_TYPE_GLYPH.links],
		["transformers", t`Transformers`, MAP_TYPE_GLYPH.transformers],
		["generators", t`Generators`, MAP_TYPE_GLYPH.generators],
		["loads", t`Loads`, MAP_TYPE_GLYPH.loads],
		["storage_units", t`Storage units`, MAP_TYPE_GLYPH.storage_units],
		["stores", t`Stores`, null],
		["names", t`Bus names`, MAP_TYPE_GLYPH.buses],
	];
	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size="icon-lg"
						aria-label={t`Show on map`}
						title={t`Show on map`}
					/>
				}
			>
				<LayersIcon />
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="start"
				sideOffset={8}
				collisionAvoidance={{ fallbackAxisSide: "none" }}
				className="w-56 gap-0 overflow-hidden"
			>
				<div className="flex h-8 items-center justify-between gap-3 px-2">
					<PopoverTitle>{t`Show on the map`}</PopoverTitle>
					{hidden.size > 0 && (
						<Button
							variant="ghost"
							size="xs"
							className="text-muted-foreground"
							onClick={() => onHiddenChange(new Set())}
						>
							{t`Reset`}
						</Button>
					)}
				</div>
				<ScrollArea className="flex min-h-0 flex-col">
					{rows.map(([kind, label, glyph]) => (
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
										onHiddenChange(next);
									}}
								/>
								{glyph === null ? (
									<StoreGlyph className="size-3" />
								) : (
									<ComponentGlyph glyph={glyph} className="size-3" />
								)}
								{label}
							</label>
							<Button
								variant="ghost"
								size="xs"
								aria-label={t`Only ${label}`}
								className="text-muted-foreground opacity-0 group-hover/kind:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
								onClick={() =>
									onHiddenChange(
										new Set(
											rows
												.map(([other]) => other)
												.filter((other) => other !== kind),
										),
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
