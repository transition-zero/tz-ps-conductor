import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, type RefObject, useState } from "react";
import {
	LEGEND_CARRIERS,
	type MapKind,
	SMALL_NETWORK_BUSES,
} from "@/features/map/constants";
import { StoreGlyph } from "@/features/map/store-glyph";
import type { drawNetwork } from "@/features/map/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Button } from "@/ui/button";
import { SearchIcon, ShapesIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

type Row = [Exclude<MapKind, "names">, string, string, ReactNode];

const focus = (element: HTMLElement | null) => element?.focus();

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
						carrier.color === null ? undefined : { background: carrier.color }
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
					<Button
						variant="ghost"
						size="icon-lg"
						aria-label={t`Legend`}
						title={t`Legend`}
					/>
				}
			>
				<ShapesIcon />
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="start"
				sideOffset={8}
				aria-label={t`Legend`}
				className="max-h-(--available-height) w-62 gap-0 overflow-hidden p-0"
			>
				<ScrollArea className="flex min-h-0 flex-col">
					{section(t`On the map`, onMap)}
					{section(t`At each bus`, atBus)}
					{carriers.length > 0 && (
						<section className="border-t px-1 pt-1 pb-1">
							<h3 className="flex h-9 items-center px-2 font-medium">
								{t`Carriers`}
							</h3>
							{all && (
								<div className="mx-1 mb-1.5 flex h-9 items-center gap-2 rounded-lg bg-background px-3">
									<SearchIcon className="size-4 shrink-0 text-foreground-secondary" />
									<input
										ref={focus}
										type="search"
										value={query}
										onChange={(event) => setQuery(event.target.value)}
										placeholder={t`${plural(carriers.length, {
											one: "Search # carrier",
											other: "Search # carriers",
										})}`}
										aria-label={t`Search carriers`}
										className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
									/>
								</div>
							)}
							{all && matches.length === 0 && (
								<p className="flex h-8 items-center px-2 text-muted-foreground">
									{t`No carrier matches`}
								</p>
							)}
							{all ? (
								<ScrollArea className="flex max-h-50 flex-col">
									<ul>{items}</ul>
								</ScrollArea>
							) : (
								<ul>{items}</ul>
							)}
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
						</section>
					)}
					{network.buses > SMALL_NETWORK_BUSES && (
						<p className="border-t px-3 py-2.5 text-xs text-muted-foreground">
							{t`Bubble = nearby buses, sized by installed MW`}
						</p>
					)}
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
