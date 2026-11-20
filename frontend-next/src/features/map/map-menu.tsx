import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { RefObject } from "react";
import { MAP_TYPE_GLYPH, type MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import {
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
} from "@/ui/context-menu";
import { ExternalLinkIcon, PanelRightIcon, ScanIcon } from "@/ui/icons";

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
	onSelect,
}: {
	menu: MapMenuTarget | null;
	finalFocus: () => HTMLElement | null;
	container: RefObject<HTMLElement | null>;
	project: string;
	name: string;
	version?: string;
	onInspect: (selection: Selection) => void;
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
			<ContextMenuGroup>
				<ContextMenuLabel>{title}</ContextMenuLabel>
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
							onClick={() => onInspect({ type: "buses", name: bus })}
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
						<ContextMenuItem
							render={
								version === undefined ? (
									<Link
										to="/projects/$project/networks/$name/components/$type"
										params={{ project, name, type: menu.selection.type }}
									/>
								) : (
									<Link
										to="/projects/$project/networks/$name/versions/$version/components/$type"
										params={{
											project,
											name,
											version,
											type: menu.selection.type,
										}}
									/>
								)
							}
						>
							<ExternalLinkIcon />
							{t`Open row in Components`}
						</ContextMenuItem>
					</>
				)}
			</ContextMenuGroup>
		</ContextMenuContent>
	);
}
