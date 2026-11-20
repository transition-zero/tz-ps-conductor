import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { RefObject } from "react";
import { MAP_TYPE_GLYPH, type MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { placeLink } from "@/features/shell/place-link";
import {
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
} from "@/ui/context-menu";
import {
	ExternalLinkIcon,
	ListFilterIcon,
	PanelRightIcon,
	ScanIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

export type MapMenuTarget = { at: { x: number; y: number } } & (
	| { kind: "component"; selection: Selection }
	| { kind: "spot"; names: string[]; title: string }
	| { kind: "bubble"; title: string; onZoom: () => void }
);

export function MapMenu({
	menu,
	finalFocus,
	container,
	project,
	name,
	version,
	onInspect,
	onShowInTable,
	onPick,
	onSelect,
}: {
	menu: MapMenuTarget | null;
	finalFocus: () => HTMLElement | null;
	container: RefObject<HTMLElement | null>;
	project: string;
	name: string;
	version?: string;
	onInspect: (selection: Selection) => void;
	onShowInTable: (bus: string) => void;
	onPick: (selection: Selection) => void;
	onSelect: (selection: Selection) => void;
}) {
	const { t } = useLingui();
	if (menu === null) return null;
	const anchor = {
		getBoundingClientRect: () =>
			DOMRect.fromRect({ x: menu.at.x, y: menu.at.y, width: 0, height: 0 }),
	};
	const select: Record<MapType, string> = {
		buses: t`Select bus`,
		lines: t`Select line`,
		links: t`Select link`,
		transformers: t`Select transformer`,
		generators: t`Select generator`,
		loads: t`Select load`,
		storage_units: t`Select storage unit`,
		stores: t`Select store`,
	};
	const title = menu.kind === "component" ? menu.selection.name : menu.title;
	return (
		<ContextMenuContent
			anchor={anchor}
			container={container}
			finalFocus={finalFocus}
		>
			<ContextMenuGroup className="flex min-h-0 flex-col">
				<ContextMenuLabel>{title}</ContextMenuLabel>
				<ScrollArea className="flex min-h-0 flex-col">
					{menu.kind === "bubble" && (
						<ContextMenuItem onClick={menu.onZoom}>
							<ScanIcon />
							{t`Zoom here`}
						</ContextMenuItem>
					)}
					{menu.kind === "spot" &&
						menu.names.map((bus) => (
							<ContextMenuItem
								key={bus}
								onClick={() => onPick({ type: "buses", name: bus })}
							>
								<ComponentGlyph glyph={MAP_TYPE_GLYPH.buses} />
								{bus}
							</ContextMenuItem>
						))}
					{menu.kind === "component" && (
						<>
							<ContextMenuItem onClick={() => onInspect(menu.selection)}>
								<PanelRightIcon />
								{t`Open in inspector`}
							</ContextMenuItem>
							<ContextMenuItem onClick={() => onSelect(menu.selection)}>
								<ComponentGlyph glyph={MAP_TYPE_GLYPH[menu.selection.type]} />
								{select[menu.selection.type]}
							</ContextMenuItem>
							{menu.selection.type === "buses" && (
								<ContextMenuItem
									onClick={() => onShowInTable(menu.selection.name)}
								>
									<ListFilterIcon />
									{t`Show in table`}
								</ContextMenuItem>
							)}
							<ContextMenuItem
								render={
									<Link
										{...placeLink(project, name, version ?? null, {
											tab: "components",
											type: menu.selection.type,
										})}
									/>
								}
							>
								<ExternalLinkIcon />
								{t`Open row in Components`}
							</ContextMenuItem>
						</>
					)}
				</ScrollArea>
			</ContextMenuGroup>
		</ContextMenuContent>
	);
}
