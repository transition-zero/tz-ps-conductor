import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, type RefObject, useState } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import {
	LEGEND_CARRIERS,
	MAP_TYPES,
	type MapKind,
} from "@/features/map/constants";
import type { drawNetwork } from "@/features/map/network";
import { StoreGlyph } from "@/features/map/store-glyph";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Button } from "@/ui/button";
import { SearchIcon, ShapesIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

type Row = [Exclude<MapKind, "names">, string, string, ReactNode];

export function MapLegend({
	network,
	container,
}: {
	network: ReturnType<typeof drawNetwork>;
	container: RefObject<HTMLElement | null>;
}) {
	const { t, i18n } = useLingui();
	const [all, setAll] = useState(false);
	const [query, setQuery] = useState("");
	const onMap: Row[] = [
		["buses", t`Bus`, t`Buses`, <ComponentGlyph key="bus" glyph="node" />],
		[
			"lines",
			t`Line`,
			t`AC lines; thicker lines carry more (s_nom)`,
			<svg key="line" aria-hidden width="22" height="8">
				<line
					x1="1"
					y1="4"
					x2="21"
					y2="4"
					strokeWidth="2.5"
					strokeLinecap="round"
					className="stroke-foreground-secondary"
				/>
			</svg>,
		],
		[
			"links",
			t`Link`,
			t`Controllable links such as HVDC`,
			<svg key="link" aria-hidden width="22" height="8">
				<line
					x1="1"
					y1="4"
					x2="21"
					y2="4"
					strokeWidth="2.5"
					strokeLinecap="round"
					strokeDasharray="5 3.5"
					className="stroke-type-link"
				/>
			</svg>,
		],
		[
			"transformers",
			t`Transformer`,
			t`Transformers between voltage levels`,
			<ComponentGlyph key="transformer" glyph="transformer" />,
		],
	];
	const atBus: Row[] = [
		[
			"generators",
			t`Generator`,
			t`Generators at their bus`,
			<ComponentGlyph key="generator" glyph="generator" />,
		],
		[
			"loads",
			t({ message: "Load", context: "component type" }),
			t`Loads at their bus`,
			<ComponentGlyph key="load" glyph="load" />,
		],
		[
			"storage_units",
			t`Storage unit`,
			t`Storage units at their bus`,
			<ComponentGlyph key="storage_unit" glyph="storage_unit" />,
		],
		[
			"stores",
			t({ message: "Store", context: "component type" }),
			t`Stores at their bus`,
			<StoreGlyph key="store" />,
		],
	];
	const section = (title: string, rows: Row[]) => {
		const shown = rows.filter(([kind]) => network.counts[kind] > 0);
		return (
			shown.length > 0 && (
				<section className="border-t px-1 pt-1 pb-1 first:border-t-0">
					<h3 className="flex h-9 items-center px-2 font-medium">{title}</h3>
					<ul>
						{shown.map(([kind, label, hint, icon]) => (
							<li
								key={kind}
								title={hint}
								className="flex h-8 items-center gap-2.5 px-2 text-foreground-secondary"
							>
								<span className="flex w-5.5 shrink-0 items-center justify-center">
									{icon}
								</span>
								<span className="flex-1">{label}</span>
								<span className="text-xs text-muted-foreground tabular-nums">
									{i18n.number(network.counts[kind])}
								</span>
							</li>
						))}
					</ul>
				</section>
			)
		);
	};
	const draftLine = (className: string, dashes?: string) => (
		<svg aria-hidden width="22" height="8">
			<line
				x1="2"
				y1="4"
				x2="20"
				y2="4"
				strokeWidth="2.5"
				strokeLinecap="round"
				strokeDasharray={dashes}
				className={className}
			/>
		</svg>
	);
	const draft = [
		MAP_TYPES.some((type) => network.marked[type].size > 0) && {
			key: "marked",
			label: t`Added or changed`,
			hint: t`Added or changed in your draft`,
			icon: draftLine("stroke-warning"),
		},
		network.ghosts.buses.length +
			network.ghosts.branches.length +
			network.ghosts.markers.length >
			0 && {
			key: "removed",
			label: t`Removed`,
			hint: t`Removed in your draft, drawn where it was saved`,
			icon: draftLine("stroke-muted-foreground opacity-50", "0.5 4"),
		},
	].filter((row) => row !== false);
	const carriers = network.legend;
	const needle = query.trim().toLowerCase();
	const matches = carriers.filter((carrier) =>
		`${carrier.label} ${carrier.name}`.toLowerCase().includes(needle),
	);
	const listed = all ? matches : carriers.slice(0, LEGEND_CARRIERS);
	const items = listed.map((carrier) => (
		<li
			key={carrier.name}
			className="flex h-8 items-center gap-2.5 px-2 text-foreground-secondary"
		>
			<span className="flex w-5.5 shrink-0 items-center justify-center">
				<span
					className="size-2.5 rounded-full bg-muted-foreground"
					style={
						carrier.color === null
							? undefined
							: { backgroundColor: carrier.color }
					}
				/>
			</span>
			<span className="truncate">{carrier.label}</span>
		</li>
	));

	return (
		<Popover
			onOpenChange={(open) => {
				if (open) return;
				setAll(false);
				setQuery("");
			}}
		>
			<PopoverTrigger
				render={
					<TooltipButton
						variant="ghost"
						size="icon-lg"
						label={t`Legend`}
						side="bottom"
						container={container}
					/>
				}
			>
				<ShapesIcon />
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="start"
				sideOffset={8}
				collisionAvoidance={{ side: "none" }}
				aria-label={t`Legend`}
				className="w-62 gap-0 overflow-hidden p-0"
			>
				<ScrollArea className="flex min-h-0 flex-col">
					{section(t`On the map`, onMap)}
					{section(t`At each bus`, atBus)}
					{draft.length > 0 && (
						<section className="border-t px-1 pt-1 pb-1 first:border-t-0">
							<h3 className="flex h-9 items-center px-2 font-medium">
								{t`Your draft`}
							</h3>
							<ul>
								{draft.map(({ key, label, hint, icon }) => (
									<li
										key={key}
										title={hint}
										className="flex h-8 items-center gap-2.5 px-2 text-foreground-secondary"
									>
										<span className="flex w-5.5 shrink-0 items-center justify-center">
											{icon}
										</span>
										<span className="flex-1">{label}</span>
									</li>
								))}
							</ul>
						</section>
					)}
					{carriers.length > 0 && (
						<section className="border-t px-1 pt-1 pb-1">
							<h3 className="flex h-9 items-center px-2 font-medium">
								{t`Carriers`}
							</h3>
							{all && (
								<InputGroup variant="filled" className="mx-1 mb-1.5 h-9 w-auto">
									<InputGroupAddon className="ps-3 text-foreground-secondary">
										<SearchIcon />
									</InputGroupAddon>
									<InputGroupInput
										autoFocus
										type="search"
										value={query}
										onChange={(event) => setQuery(event.target.value)}
										placeholder={t`${plural(carriers.length, {
											one: "Search # carrier",
											other: "Search # carriers",
										})}`}
										aria-label={t`Search carriers`}
									/>
								</InputGroup>
							)}
							{all && matches.length === 0 && (
								<p className="flex h-8 items-center px-2 text-muted-foreground">
									{t`No carrier matches`}
								</p>
							)}
							<ScrollArea className="flex max-h-50 flex-col">
								<ul>{items}</ul>
							</ScrollArea>
						</section>
					)}
				</ScrollArea>
				<div className="shrink-0 border-t px-1 pb-1">
					{carriers.length > LEGEND_CARRIERS && (
						<Button
							variant="ghost"
							size="lg"
							className="w-full justify-start px-2 font-normal text-muted-foreground"
							onClick={() => {
								setAll(!all);
								setQuery("");
							}}
						>
							{all
								? t`Show fewer`
								: t`Show all ${i18n.number(carriers.length)}`}
						</Button>
					)}
					<p className="px-3 py-2.5 text-xs text-muted-foreground">
						{t`Bubble = nearby buses, sized by installed MW`}
					</p>
				</div>
			</PopoverContent>
		</Popover>
	);
}
