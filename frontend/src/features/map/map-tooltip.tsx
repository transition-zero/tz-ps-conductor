import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type RefObject, useMemo } from "react";
import {
	TOOLTIP_GAP_PX,
	TOOLTIP_ROOM_PX,
	TOOLTIP_ROWS,
} from "@/features/map/constants";
import { bubbleMix, type clusterIndex } from "@/features/map/draw-zoom";
import type { drawNetwork, MarkerMember } from "@/features/map/network";
import { HoverCard, HoverCardContent } from "@/ui/hover-card";

export type MapHover = {
	layer: string;
	properties: Record<string, unknown>;
	x: number;
	y: number;
	width: number;
	height: number;
};

type Row = [string, string];

// A load has no value to rank its members by, so its order comes from the name instead.
function sortMembers(
	members: readonly MarkerMember[],
	type: string,
): MarkerMember[] {
	return type === "load"
		? [...members].sort((a, b) => a.name.localeCompare(b.name))
		: [...members].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

export function MapTooltip({
	hover,
	network,
	index,
	container,
}: {
	hover: MapHover;
	network: ReturnType<typeof drawNetwork>;
	index: ReturnType<typeof clusterIndex>;
	container: RefObject<HTMLElement | null>;
}) {
	const { t, i18n } = useLingui();
	const bubbleId =
		hover.layer === "bubbles" ? Number(hover.properties.id) : null;
	const mix = useMemo(
		() => (bubbleId === null ? null : bubbleMix(network, index, bubbleId)),
		[network, index, bubbleId],
	);
	const number = (value: number, digits = 0) =>
		i18n.number(
			value,
			value !== 0 && Math.abs(value) < 1
				? { maximumSignificantDigits: 2 }
				: { maximumFractionDigits: digits },
		);
	const large = (value: number) => Math.abs(Math.round(value)) >= 1000;
	const power = (mw: number) =>
		large(mw) ? t`${number(mw / 1000, 1)} GW` : t`${number(mw)} MW`;
	const apparent = (mva: number) =>
		large(mva) ? t`${number(mva / 1000, 1)} GVA` : t`${number(mva)} MVA`;
	const energy = (mwh: number) =>
		large(mwh) ? t`${number(mwh / 1000, 1)} GWh` : t`${number(mwh)} MWh`;
	const more = (count: number) => t`${number(count)} more`;
	const carrierLabel = (carrier: string) =>
		carrier === "" ? "—" : (network.carriers.get(carrier)?.label ?? carrier);
	const ranked = (mix: Map<string, number> | undefined) =>
		[...(mix ?? [])]
			.sort(([, a], [, b]) => b - a)
			.map(([carrier, mw]) => ({
				carrier,
				mw,
				label: carrierLabel(carrier),
				color:
					network.carriers.get(carrier)?.color ??
					"var(--color-muted-foreground)",
			}));
	const { properties } = hover;
	const name = String(properties.name ?? "");

	let title = "";
	const rows: Row[] = [];
	let parts: ReturnType<typeof ranked> = [];
	let bubble = false;
	let installed = false;

	if (hover.layer === "buses" || hover.layer === "bus-dots") {
		const spot =
			Number(properties.buses) > 1 ? network.spotById.get(name) : undefined;
		if (spot) {
			title = spot.label;
			for (const bus of spot.names.slice(0, TOOLTIP_ROWS.several)) {
				const detail = network.details.get(bus);
				rows.push([
					bus,
					t`${carrierLabel(detail?.carrier || "AC")} · ${number(detail?.vNom ?? 0, 2)} kV`,
				]);
			}
			if (spot.names.length > TOOLTIP_ROWS.several)
				rows.push([more(spot.names.length - TOOLTIP_ROWS.several), ""]);
		} else {
			const detail = network.details.get(name);
			title = name;
			rows.push(
				[t`Carrier`, carrierLabel(detail?.carrier || "AC")],
				[t`Voltage`, t`${number(detail?.vNom ?? 0, 2)} kV`],
			);
			parts = ranked(detail?.mix);
			installed = true;
		}
	} else if (hover.layer === "branch-hits" || hover.layer === "link-hits") {
		const type = hover.layer === "link-hits" ? "link" : properties.type;
		const branch = network.branchOf.get(`${type} ${name}`);
		title = name;
		if (branch?.type === "link")
			rows.push(
				[t`Carrier`, carrierLabel(branch.carrier || "DC")],
				[t`Capacity`, t`${number(branch.capacity)} MW`],
			);
		else if (branch) {
			rows.push([t`Rating`, t`${number(branch.capacity)} MVA`]);
			if (branch.type === "line")
				rows.push([t`Length`, t`${number(branch.length ?? 0)} km`]);
		}
	} else if (hover.layer === "markers") {
		const group = network.members.get(String(properties.id));
		const members = group?.members ?? [];
		const [only] = members;
		if (group && members.length > 1) {
			const label = group.carrier
				? carrierLabel(group.carrier)
				: {
						generator: t`Generator`,
						load: t({ message: "Load", context: "component type" }),
						storage_unit: t`Storage unit`,
						store: t({ message: "Store", context: "component type" }),
					}[group.type];
			title = t`${label} · ${number(members.length)}`;
			const unit = group.type === "store" ? energy : power;
			for (const member of sortMembers(members, group.type).slice(
				0,
				TOOLTIP_ROWS.several,
			))
				rows.push([
					member.name,
					group.type === "load" ? member.bus : unit(member.value ?? 0),
				]);
			if (members.length > TOOLTIP_ROWS.several)
				rows.push([more(members.length - TOOLTIP_ROWS.several), ""]);
		} else if (group && only) {
			title = only.name;
			const carrier = carrierLabel(group.carrier ?? "");
			if (group.type === "load") rows.push([t`Bus`, only.bus]);
			else if (group.type === "store")
				rows.push([t`Carrier`, carrier], [t`Energy`, energy(only.value ?? 0)]);
			else
				rows.push(
					[t`Carrier`, carrier],
					[
						group.type === "generator" ? t`Capacity` : t`Power`,
						power(only.value ?? 0),
					],
				);
		}
	} else if (hover.layer === "bubbles") {
		bubble = true;
		const buses = Number(properties.buses);
		const mw = Number(properties.mw);
		const count = t`${plural(buses, { one: "# bus", other: "# buses" })}`;
		title = mw > 0 ? t`${count} · ${power(mw)} installed` : count;
		parts = ranked(mix ?? undefined).slice(0, TOOLTIP_ROWS.bubble);
	} else if (hover.layer === "merged-hits") {
		const count = (key: string) => Number(properties[key] ?? 0);
		const listed = [
			count("lines") > 0 &&
				t`${plural(count("lines"), { one: "# line", other: "# lines" })} · ${apparent(count("lineCapacity"))}`,
			count("transformers") > 0 &&
				t`${plural(count("transformers"), { one: "# transformer", other: "# transformers" })} · ${apparent(count("transformerCapacity"))}`,
			count("links") > 0 &&
				t`${plural(count("links"), { one: "# link", other: "# links" })} · ${power(count("linkCapacity"))}`,
		].filter((part) => part !== false);
		title = listed.reduce(
			(list, part) =>
				list === ""
					? part
					: t({ message: `${list}, ${part}`, context: "a list of parts" }),
			"",
		);
	}

	const room = bubble ? TOOLTIP_ROOM_PX.bubble : TOOLTIP_ROOM_PX.component;
	const above = hover.y > hover.height / 2;
	const anchor = {
		getBoundingClientRect: () => {
			const box = container.current?.getBoundingClientRect();
			const x = (box?.left ?? 0) + hover.x + TOOLTIP_GAP_PX;
			const y = (box?.top ?? 0) + hover.y;
			return new DOMRect(x, y, 0, 0);
		},
	};
	const total = parts.reduce((sum, part) => sum + part.mw, 0);
	const mixRow = (part: (typeof parts)[number], value: string) => (
		<div
			key={part.carrier}
			className="flex items-center justify-between gap-4 text-xs"
		>
			<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
				<span
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: part.color }}
				/>
				<span className="truncate">{part.label}</span>
			</span>
			<span className="tabular-nums">{value}</span>
		</div>
	);

	return (
		<HoverCard open>
			<HoverCardContent
				role="tooltip"
				container={container}
				anchor={anchor}
				side={above ? "top" : "bottom"}
				align="start"
				sideOffset={TOOLTIP_GAP_PX}
				alignOffset={0}
				collisionAvoidance={{
					side: "flip",
					align: "shift",
					fallbackAxisSide: "none",
				}}
				style={{ maxWidth: Math.min(room, hover.width) }}
				className="pointer-events-none max-h-(--available-height) w-auto min-w-37.5 overflow-hidden px-3.5 py-3 wrap-break-word data-open:animate-none data-closed:animate-none"
			>
				<div className="text-xs font-medium">{title}</div>
				{rows.length > 0 && (
					<div className="mt-2 flex flex-col gap-1">
						{rows.map(([label, value]) => (
							<div key={label} className="flex justify-between gap-4 text-xs">
								<span className="min-w-0 text-muted-foreground">{label}</span>
								<span className="min-w-0 text-end tabular-nums wrap-anywhere">
									{value}
								</span>
							</div>
						))}
					</div>
				)}
				{bubble && parts.length > 0 && (
					<div className="mt-2 flex flex-col gap-1">
						{parts.map((part) => mixRow(part, power(part.mw)))}
					</div>
				)}
				{installed && (
					<div className="mt-2.5 w-52.5 max-w-full border-t pt-2.5">
						<div className="flex items-baseline gap-1.5">
							<span className="text-lg font-medium tabular-nums">
								{large(total) ? number(total / 1000, 1) : number(total)}
							</span>
							<span className="text-xs text-muted-foreground">
								{large(total) ? t`GW installed` : t`MW installed`}
							</span>
						</div>
						<div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-muted">
							{parts.map((part) => (
								<span
									key={part.carrier}
									style={{
										width: `${(part.mw / total) * 100}%`,
										backgroundColor: part.color,
									}}
								/>
							))}
						</div>
						<div className="mt-2 flex flex-col gap-1">
							{parts
								.slice(0, TOOLTIP_ROWS.mix)
								.map((part) => mixRow(part, power(part.mw)))}
							{parts.length > TOOLTIP_ROWS.mix && (
								<div className="text-xs text-muted-foreground">
									{more(parts.length - TOOLTIP_ROWS.mix)}
								</div>
							)}
						</div>
					</div>
				)}
			</HoverCardContent>
		</HoverCard>
	);
}
