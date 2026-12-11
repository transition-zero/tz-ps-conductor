import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { RefObject } from "react";
import { MAP_TYPE_GLYPH, type MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/selection";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { placeLink } from "@/features/shell/place-link";
import {
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuSub,
	ContextMenuSubContent,
	ContextMenuSubTrigger,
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
	pinned,
	onInspect,
	onShowInTable,
	onSelect,
}: {
	menu: MapMenuTarget | null;
	finalFocus: () => HTMLElement | null;
	container: RefObject<HTMLElement | null>;
	project: string;
	name: string;
	pinned?: string;
	onInspect: (selection: Selection) => void;
	onShowInTable: (bus: string) => void;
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
	const actions = (selection: Selection) => (
		<>
			<ContextMenuItem onClick={() => onInspect(selection)}>
				<PanelRightIcon />
				{t`Open in inspector`}
			</ContextMenuItem>
			<ContextMenuSeparator />
			<ContextMenuItem onClick={() => onSelect(selection)}>
				<ComponentGlyph glyph={MAP_TYPE_GLYPH[selection.type]} />
				{select[selection.type]}
			</ContextMenuItem>
			{selection.type === "buses" && (
				<ContextMenuItem onClick={() => onShowInTable(selection.name)}>
					<ListFilterIcon />
					{t`Show in table`}
				</ContextMenuItem>
			)}
			<ContextMenuItem
				render={
					<Link
						{...placeLink(project, name, pinned ?? null, {
							tab: "components",
							type: selection.type,
						})}
					/>
				}
			>
				<ExternalLinkIcon />
				{t`Open row in Components`}
			</ContextMenuItem>
		</>
	);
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
							<ContextMenuSub key={bus}>
								<ContextMenuSubTrigger>
									<ComponentGlyph glyph={MAP_TYPE_GLYPH.buses} />
									{bus}
								</ContextMenuSubTrigger>
								<ContextMenuSubContent container={container}>
									{actions({ type: "buses", name: bus })}
								</ContextMenuSubContent>
							</ContextMenuSub>
						))}
					{menu.kind === "component" && actions(menu.selection)}
				</ScrollArea>
			</ContextMenuGroup>
		</ContextMenuContent>
	);
}
