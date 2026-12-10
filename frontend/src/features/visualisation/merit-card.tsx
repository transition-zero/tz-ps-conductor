import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId, useMemo } from "react";
import { bucketStarts } from "@/components/chart";
import { formatLabel, snapshotStep } from "@/components/chart/time";
import { type MapData, networkMapQueryOptions } from "@/features/map/map-reads";
import type { Network as DrawnNetwork } from "@/features/map/network";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { answered } from "@/features/visualisation/map-views";
import type { MeritCard as MeritCardModel } from "@/features/visualisation/model";
import {
	type LinkedMapFrame,
	type MapBounds,
	useLinkedMap,
} from "@/features/visualisation/use-linked-map";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { useDebounced } from "@/hooks/use-debounced";
import { ChartColumn } from "@/ui/icons";

export const MERIT_BUSES = 8;
// Waits for the map to stop moving before the buses, and so the reads, change.
const PAN_PAUSE = 400;
const FALLBACK_COLOURS = [
	"#4e79a7",
	"#f28e2b",
	"#e15759",
	"#76b7b2",
	"#59a14f",
	"#edc948",
	"#b07aa1",
	"#ff9da7",
	"#9c755f",
	"#bab0ac",
];

interface Unit {
	name: string;
	carrier: string;
}

interface BusUnits {
	bus: string;
	units: Unit[];
}

/**
 * The buses a merit order shows: of the buses inside `bounds` that hold a generator, the
 * `count` with the most load, then the most generating capacity.
 */
export function pickMeritBuses(
	network: DrawnNetwork,
	data: MapData,
	bounds: MapBounds | null,
	count = MERIT_BUSES,
): BusUnits[] {
	const unitsOf = new Map<string, Unit[]>();
	const capacityOf = new Map<string, number>();
	data.generators.name.forEach((name, at) => {
		const bus = data.generators.bus[at];
		if (bus == null) return;
		const units = unitsOf.get(bus) ?? [];
		units.push({ name, carrier: data.generators.carrier[at] ?? "" });
		unitsOf.set(bus, units);
		capacityOf.set(
			bus,
			(capacityOf.get(bus) ?? 0) + (data.generators.p_nom[at] ?? 0),
		);
	});
	const inside = ([x, y]: readonly number[]) =>
		bounds === null ||
		((x ?? 0) >= bounds[0][0] &&
			(x ?? 0) <= bounds[1][0] &&
			(y ?? 0) >= bounds[0][1] &&
			(y ?? 0) <= bounds[1][1]);
	const seen = network.spots
		.filter(({ at }) => inside(at))
		.flatMap(({ names }) => names)
		.filter((bus) => unitsOf.has(bus));
	const loadOf = (bus: string) => network.details.get(bus)?.load ?? 0;
	return seen
		.sort(
			(a, b) =>
				loadOf(b) - loadOf(a) ||
				(capacityOf.get(b) ?? 0) - (capacityOf.get(a) ?? 0) ||
				a.localeCompare(b),
		)
		.slice(0, count)
		.map((bus) => ({ bus, units: unitsOf.get(bus) ?? [] }));
}

export interface MeritCardProps {
	network: Network;
	card: MeritCardModel;
	/** The map it follows, resolved from `card.map` or the dashboard's first map. */
	mapId: string | null;
	handle?: ReactNode;
	menu?: ReactNode;
}

export function MeritCard({
	network,
	card,
	mapId,
	handle,
	menu,
}: MeritCardProps) {
	const { t } = useLingui();
	const titleId = useId();
	const frame = useLinkedMap(card.map ?? mapId);
	const solved = network.results_run_id != null;
	const title = t`Merit order`;

	let body: ReactNode;
	if (mapId === null && card.map === null)
		body = (
			<ChartCardState>{t`Add a map to this dashboard to follow`}</ChartCardState>
		);
	else if (!solved)
		body = (
			<ChartCardState>{t`Solve the latest version to see the merit order`}</ChartCardState>
		);
	else if (!frame?.network)
		body = <ChartCardState>{t`Waiting for the map…`}</ChartCardState>;
	else body = <MeritFacets network={network} frame={frame} />;

	return (
		<section
			data-slot="merit-card"
			aria-labelledby={titleId}
			className="@container flex h-full min-w-0 flex-col overflow-hidden rounded-lg border bg-card"
		>
			<header className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5 text-sm">
				{handle}
				<ChartColumn
					aria-hidden
					className="size-3.5 shrink-0 text-muted-foreground"
				/>
				<h2 id={titleId} className="min-w-0 truncate font-medium">
					{title}
				</h2>
				<div className="ms-auto flex shrink-0 items-center gap-1">{menu}</div>
			</header>
			{body}
		</section>
	);
}

interface Facet {
	bus: string;
	blocks: {
		name: string;
		carrier: string;
		cost: number;
		available: number;
		dispatch: number;
	}[];
	price: number | null;
	load: number | null;
}

function MeritFacets({
	network,
	frame,
}: {
	network: Network;
	frame: LinkedMapFrame;
}) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const period = network.timesteps ?? [];
	const map = useQuery(
		networkMapQueryOptions(project, name, network.version_id ?? undefined),
	);
	const bounds = useDebounced(frame.bounds, PAN_PAUSE);
	const picked = useMemo(
		() =>
			map.data && frame.network
				? pickMeritBuses(frame.network, map.data, bounds)
				: [],
		[map.data, frame.network, bounds],
	);
	const buses = picked.map(({ bus }) => bus);
	const colourOf = useMemo(() => {
		const colours = new Map<string, string>();
		const carriers = map.data?.carriers;
		carriers?.name.forEach((carrier, at) => {
			const colour = carriers.color[at];
			if (colour) colours.set(carrier, colour);
		});
		let next = 0;
		return (carrier: string) => {
			let colour = colours.get(carrier);
			if (!colour) {
				colour = FALLBACK_COLOURS[next % FALLBACK_COLOURS.length] ?? "#888";
				next += 1;
				colours.set(carrier, colour);
			}
			return colour;
		};
	}, [map.data]);

	// The map's own steps: its bucket starts at its resolution, or one mean over a still
	// map's window.
	const offset = frame.window?.offset ?? 0;
	const limit = frame.window?.length ?? period.length;
	const starts = frame.plays
		? bucketStarts(period, frame.window, frame.resolution)
		: [offset];
	const time = {
		offset,
		limit,
		...(starts && { bucket_starts: starts }),
	};
	const timed = period.length > 0;
	const byTime = (
		expression: string,
		type: string,
		by: "component" | "bus",
	): ValueQuery => ({
		expression,
		group_by: timed ? ["time", by] : [by],
		...(by === "bus" && { aggregate: "sum" }),
		...(timed && { time, over_time: "mean" }),
		filter: {
			component_type: type,
			conditions: [{ key: "bus", operator: "in", values: buses }],
		},
	});
	const bodies: ValueQuery[] = [
		byTime("Generator.marginal_cost", "Generator", "component"),
		byTime(
			"Generator.p_nom_opt * Generator.p_max_pu",
			"Generator",
			"component",
		),
		byTime("Generator.p", "Generator", "component"),
		byTime("Load.p", "Load", "bus"),
		{
			expression: "Bus.marginal_price",
			group_by: timed ? ["time", "component"] : ["component"],
			...(timed && { time, over_time: "mean" }),
		},
	];
	const reads = useQueries({
		queries: bodies.map((body) => ({
			...valuesQueryOptions(project, name, network, body),
			enabled: buses.length > 0,
		})),
	});
	const failed = reads.find((read) => read.isError);
	const answers = reads.map((read) =>
		read.data ? answered(read.data as GroupedValues) : undefined,
	);
	const [costs, available, dispatch, loads, prices] = answers;

	// The y scale holds across steps and buses, and each bus's x scale across steps, so
	// a frame moves without the axes jumping.
	const scales = useMemo(() => {
		if (!costs || !available) return undefined;
		let top = 0;
		let bottom = 0;
		const widths = new Map<string, number>();
		for (const series of [
			...costs.values.values(),
			...(prices?.values.values() ?? []),
		])
			for (const value of series)
				if (value != null) {
					top = Math.max(top, value);
					bottom = Math.min(bottom, value);
				}
		for (const { bus, units } of picked) {
			let widest = 0;
			const steps = Math.max(
				1,
				...units.map(({ name }) => available.values.get(name)?.length ?? 0),
			);
			for (let step = 0; step < steps; step += 1) {
				let total = 0;
				for (const { name } of units)
					total += Math.max(0, at(available.values.get(name), step) ?? 0);
				widest = Math.max(widest, total);
			}
			for (const value of loads?.values.get(bus) ?? [])
				widest = Math.max(widest, value ?? 0);
			widths.set(bus, widest || 1);
		}
		return { top: top || 1, bottom, widths };
	}, [costs, available, prices, loads, picked]);

	if (failed)
		return (
			<ChartCardState>{t`The merit order could not be read`}</ChartCardState>
		);
	if (map.data && picked.length === 0)
		return (
			<ChartCardState>{t`No bus with a generator is in the map's view`}</ChartCardState>
		);
	if (answers.some((answer) => answer === undefined) || !scales)
		return <ChartCardState>{t`Loading…`}</ChartCardState>;

	const step = frame.plays ? frame.step : 0;
	const facets: Facet[] = picked.map(({ bus, units }) => ({
		bus,
		blocks: units
			.map(({ name, carrier }) => ({
				name,
				carrier,
				cost: at(costs?.values.get(name), step) ?? 0,
				available: Math.max(0, at(available?.values.get(name), step) ?? 0),
				dispatch: Math.max(0, at(dispatch?.values.get(name), step) ?? 0),
			}))
			.filter(({ available }) => available > 0)
			.sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name)),
		price: at(prices?.values.get(bus), step) ?? null,
		load: at(loads?.values.get(bus), step) ?? null,
	}));
	const stamp = frame.plays ? frame.starts[frame.step] : undefined;
	const hourly = (snapshotStep(period) ?? 0) < 86_400_000;
	const when =
		stamp === undefined
			? t`Mean over the map's window`
			: formatLabel(i18n, period[stamp] ?? "", {
					hour: frame.resolution === "as-modelled" && hourly,
				});
	const carriers = [
		...new Set(facets.flatMap(({ blocks }) => blocks.map((b) => b.carrier))),
	];
	const costUnit = costs?.unit ?? "";

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pt-2 pb-3">
			<div className="grid min-h-0 flex-1 @3xl:grid-cols-4 grid-cols-2 gap-3">
				{facets.map((facet) => (
					<MeritFacet
						key={facet.bus}
						facet={facet}
						top={scales.top}
						bottom={scales.bottom}
						width={scales.widths.get(facet.bus) ?? 1}
						colourOf={colourOf}
						costUnit={costUnit}
					/>
				))}
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
				<span className="tabular-nums">{when}</span>
				<span aria-hidden>·</span>
				{carriers.map((carrier) => (
					<span key={carrier} className="flex items-center gap-1">
						<span
							aria-hidden
							className="size-2.5 rounded-xs"
							style={{ backgroundColor: colourOf(carrier) }}
						/>
						{carrier || t`No carrier`}
					</span>
				))}
				<span className="flex items-center gap-1">
					<span
						aria-hidden
						className="h-0 w-3 border-foreground border-t border-dashed"
					/>
					{t`Price`}
				</span>
				<span className="flex items-center gap-1">
					<span aria-hidden className="h-3 w-0 border-destructive border-s" />
					{t`Demand`}
				</span>
			</div>
		</div>
	);
}

const at = (series: readonly (number | null)[] | undefined, step: number) =>
	series === undefined
		? undefined
		: series.length === 1
			? series[0]
			: series[Math.min(step, series.length - 1)];

const VIEW_W = 200;
const VIEW_H = 100;

function MeritFacet({
	facet,
	top,
	bottom,
	width,
	colourOf,
	costUnit,
}: {
	facet: Facet;
	top: number;
	bottom: number;
	width: number;
	colourOf: (carrier: string) => string;
	costUnit: string;
}) {
	const { t, i18n } = useLingui();
	const number = (value: number) =>
		i18n.number(value, {
			maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1,
		});
	const x = (mw: number) => (mw / width) * VIEW_W;
	const y = (cost: number) =>
		VIEW_H - ((cost - bottom) / (top - bottom || 1)) * VIEW_H;
	const zero = y(0);
	let left = 0;
	const blocks = facet.blocks.map((block) => {
		const from = left;
		left += block.available;
		return { ...block, from };
	});
	return (
		<figure className="flex min-h-0 min-w-0 flex-col gap-1">
			<figcaption className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
				<span className="truncate font-medium" title={facet.bus}>
					{facet.bus}
				</span>
				<span className="shrink-0 text-muted-foreground tabular-nums">
					{facet.price === null ? "" : `${number(facet.price)} ${costUnit}`}
				</span>
			</figcaption>
			<svg
				viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
				preserveAspectRatio="none"
				className="min-h-16 w-full flex-1 overflow-visible rounded-sm bg-muted/40"
				role="img"
				aria-label={t`Merit order at ${facet.bus}`}
			>
				<line
					x1={0}
					x2={VIEW_W}
					y1={zero}
					y2={zero}
					className="stroke-border"
					vectorEffect="non-scaling-stroke"
				/>
				{blocks.map((block) => {
					const height = Math.max(1.5, zero - y(block.cost));
					const colour = colourOf(block.carrier);
					return (
						<g key={block.name}>
							<title>
								{`${block.name} (${block.carrier}): ${number(block.cost)} ${costUnit}, ${number(block.dispatch)} of ${number(block.available)} MW`}
							</title>
							<rect
								x={x(block.from)}
								width={Math.max(0.5, x(block.available))}
								y={zero - height}
								height={height}
								fill={colour}
								fillOpacity={0.25}
								stroke={colour}
								strokeWidth={0.5}
								vectorEffect="non-scaling-stroke"
							/>
							<rect
								x={x(block.from)}
								width={x(Math.min(block.dispatch, block.available))}
								y={zero - height}
								height={height}
								fill={colour}
							/>
						</g>
					);
				})}
				{facet.price !== null && (
					<line
						x1={0}
						x2={VIEW_W}
						y1={y(facet.price)}
						y2={y(facet.price)}
						className="stroke-foreground"
						strokeDasharray="4 3"
						vectorEffect="non-scaling-stroke"
					/>
				)}
				{facet.load !== null && facet.load > 0 && (
					<line
						x1={x(facet.load)}
						x2={x(facet.load)}
						y1={0}
						y2={VIEW_H}
						className="stroke-destructive"
						vectorEffect="non-scaling-stroke"
					/>
				)}
			</svg>
			<div className="flex justify-between text-xs text-muted-foreground tabular-nums">
				<span>
					{facet.load === null ? "" : t`Demand ${number(facet.load)} MW`}
				</span>
				<span>{t`${number(width)} MW`}</span>
			</div>
		</figure>
	);
}
