import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { bucketStarts } from "@/components/chart";
import { formatLabel, snapshotStep } from "@/components/chart/time";
import { type MapData, networkMapQueryOptions } from "@/features/map/map-reads";
import type { Network as DrawnNetwork } from "@/features/map/network";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { rowsFor } from "@/features/visualisation/grid";
import { answered } from "@/features/visualisation/map-views";
import type { MeritCard as MeritCardModel } from "@/features/visualisation/model";
import {
	type LinkedMapFrame,
	type MapBounds,
	useLinkedMap,
} from "@/features/visualisation/use-linked-map";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	ChartColumn,
	EyeOffIcon,
	MinusIcon,
	PlusIcon,
	SearchIcon,
	XIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";

/** Two columns of facets, so a new row adds two. */
export const MERIT_COLUMNS = 2;
export const MERIT_DEFAULT_COUNT = 4;
export const MERIT_LEAST_ROWS = 6;
// The most buses a search can pin at once; each is a facet and a share of every read.
const MAX_PINNED = 48;
// Waits for the map to stop moving before the buses, and so the reads, change.
const PAN_PAUSE = 400;
// Not a carrier name a network can hold, so imports never take a carrier's colour.
const IMPORTS = "\u0000imports";
const FALLBACK_COLOURS = [
	"#4e79a7",
	"#f28e2b",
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

/** Each bus that holds a generator, with its generators and their total capacity. */
function busesWithUnits(data: MapData) {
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
	return { unitsOf, capacityOf };
}

/** Sorts buses by load, then generating capacity, then name. */
function rankBuses(
	buses: string[],
	network: DrawnNetwork,
	capacityOf: Map<string, number>,
) {
	const loadOf = (bus: string) => network.details.get(bus)?.load ?? 0;
	return [...buses].sort(
		(a, b) =>
			loadOf(b) - loadOf(a) ||
			(capacityOf.get(b) ?? 0) - (capacityOf.get(a) ?? 0) ||
			a.localeCompare(b),
	);
}

/**
 * The buses a merit order shows when it follows the map: of the buses inside `bounds`
 * that hold a generator and are not `hidden`, the `count` with the most load, then the
 * most generating capacity.
 */
export function pickMeritBuses(
	network: DrawnNetwork,
	data: MapData,
	bounds: MapBounds | null,
	count = MERIT_DEFAULT_COUNT,
	hidden: readonly string[] = [],
): BusUnits[] {
	const { unitsOf, capacityOf } = busesWithUnits(data);
	const inside = ([x, y]: readonly number[]) =>
		bounds === null ||
		((x ?? 0) >= bounds[0][0] &&
			(x ?? 0) <= bounds[1][0] &&
			(y ?? 0) >= bounds[0][1] &&
			(y ?? 0) <= bounds[1][1]);
	const seen = network.spots
		.filter(({ at }) => inside(at))
		.flatMap(({ names }) => names)
		.filter((bus) => unitsOf.has(bus) && !hidden.includes(bus));
	return rankBuses(seen, network, capacityOf)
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
	/** Saves a change to the card; a card that cannot be changed has none. */
	onChange?: (change: Partial<MeritCardModel>) => void;
}

export function MeritCard({
	network,
	card,
	mapId,
	handle,
	menu,
	onChange,
}: MeritCardProps) {
	const { t } = useLingui();
	const titleId = useId();
	const frame = useLinkedMap(card.map ?? mapId);
	const solved = network.results_run_id != null;
	const title = t`Merit order`;

	// The card takes as many grid rows as its content needs, so no chart scrolls.
	const content = useRef<HTMLDivElement>(null);
	const rows = card.rows;
	useEffect(() => {
		const node = content.current;
		if (!node || !onChange || typeof ResizeObserver === "undefined") return;
		const fit = () => {
			// The border's two pixels sit outside the measured content.
			const wanted = rowsFor(node.offsetHeight + 2, MERIT_LEAST_ROWS);
			if (wanted !== rows) onChange({ rows: wanted });
		};
		const observer = new ResizeObserver(fit);
		observer.observe(node);
		return () => observer.disconnect();
	}, [onChange, rows]);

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
	else
		body = (
			<MeritFacets
				network={network}
				frame={frame}
				card={card}
				onChange={onChange}
			/>
		);

	return (
		<section
			data-slot="merit-card"
			aria-labelledby={titleId}
			className="@container h-full min-w-0 overflow-hidden rounded-lg border bg-card"
		>
			<div ref={content} className="flex flex-col">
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
			</div>
		</section>
	);
}

interface Block {
	name: string;
	carrier: string;
	cost: number;
	available: number;
	dispatch: number;
}

interface Facet {
	bus: string;
	blocks: Block[];
	price: number | null;
	load: number | null;
	exports: number;
}

function MeritFacets({
	network,
	frame,
	card,
	onChange,
}: {
	network: Network;
	frame: LinkedMapFrame;
	card: MeritCardModel;
	onChange?: (change: Partial<MeritCardModel>) => void;
}) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const period = network.timesteps ?? [];
	const map = useQuery(
		networkMapQueryOptions(project, name, network.version_id ?? undefined),
	);
	const bounds = useDebounced(frame.bounds, PAN_PAUSE);
	const owned = useMemo(
		() => (map.data ? busesWithUnits(map.data) : undefined),
		[map.data],
	);
	const picked = useMemo((): BusUnits[] => {
		if (!map.data || !frame.network || !owned) return [];
		if (card.buses === null)
			return pickMeritBuses(
				frame.network,
				map.data,
				bounds,
				card.count,
				card.hidden,
			);
		return card.buses
			.filter((bus) => owned.unitsOf.has(bus) && !card.hidden.includes(bus))
			.map((bus) => ({ bus, units: owned.unitsOf.get(bus) ?? [] }));
	}, [map.data, frame.network, owned, bounds, card]);
	const buses = picked.map(({ bus }) => bus);

	const [search, setSearch] = useState("");
	const query = search.trim().toLocaleLowerCase();
	const matches = useMemo(() => {
		if (!query || !owned || !frame.network) return [];
		const found = [...owned.unitsOf.keys()].filter((bus) =>
			bus.toLocaleLowerCase().includes(query),
		);
		return rankBuses(found, frame.network, owned.capacityOf);
	}, [query, owned, frame.network]);
	const kept = matches.slice(0, MAX_PINNED);
	const showThese = () => {
		onChange?.({
			buses: kept,
			hidden: card.hidden.filter((bus) => !kept.includes(bus)),
		});
		setSearch("");
	};
	const addThese = () => {
		onChange?.({
			buses: [...new Set([...buses, ...kept])].slice(0, MAX_PINNED),
			hidden: card.hidden.filter((bus) => !kept.includes(bus)),
		});
		setSearch("");
	};
	const hideThese = (hide: readonly string[]) => {
		onChange?.({
			hidden: [...new Set([...card.hidden, ...hide])],
			buses: card.buses?.filter((bus) => !hide.includes(bus)) ?? null,
		});
		setSearch("");
	};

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
	// A bus's own values cannot be filtered by its name, so these read every bus.
	const everyBus = (expression: string): ValueQuery => ({
		expression,
		group_by: timed ? ["time", "component"] : ["component"],
		...(timed && { time, over_time: "mean" }),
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
		everyBus("Bus.marginal_price"),
		// Generation less load at the bus: below zero, the bus imports the difference.
		everyBus("Bus.p"),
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
	const [costs, available, dispatch, loads, prices, netExports] = answers;

	// The y scale holds across steps and buses, and each bus's x scale across steps, so
	// a frame moves without the axes jumping.
	const scales = useMemo(() => {
		if (!costs || !available) return undefined;
		let top = 0;
		let bottom = 0;
		const widths = new Map<string, number>();
		const shownPrices = picked.flatMap(
			({ bus }) => prices?.values.get(bus) ?? [],
		);
		for (const value of [...[...costs.values.values()].flat(), ...shownPrices])
			if (value != null) {
				top = Math.max(top, value);
				bottom = Math.min(bottom, value);
			}
		for (const { bus, units } of picked) {
			const net = netExports?.values.get(bus);
			let widest = 0;
			const steps = Math.max(
				1,
				net?.length ?? 0,
				...units.map(({ name }) => available.values.get(name)?.length ?? 0),
			);
			for (let step = 0; step < steps; step += 1) {
				let total = Math.max(0, -(at(net, step) ?? 0));
				for (const { name } of units)
					total += Math.max(0, at(available.values.get(name), step) ?? 0);
				widest = Math.max(widest, total);
			}
			for (const value of loads?.values.get(bus) ?? [])
				widest = Math.max(widest, value ?? 0);
			widths.set(bus, widest || 1);
		}
		return { top: top || 1, bottom, widths };
	}, [costs, available, prices, loads, netExports, picked]);

	const step = frame.plays ? frame.step : 0;
	const facets: Facet[] = picked.map(({ bus, units }) => {
		const price = at(prices?.values.get(bus), step) ?? null;
		const net = at(netExports?.values.get(bus), step) ?? 0;
		const blocks: Block[] = units
			.map(({ name, carrier }) => ({
				name,
				carrier,
				cost: at(costs?.values.get(name), step) ?? 0,
				available: Math.max(0, at(available?.values.get(name), step) ?? 0),
				dispatch: Math.max(0, at(dispatch?.values.get(name), step) ?? 0),
			}))
			.filter(({ available }) => available > 0);
		// An import takes the bus's price: what the power it brings in costs at this bus.
		if (net < 0)
			blocks.push({
				name: t`Imports`,
				carrier: IMPORTS,
				cost: price ?? 0,
				available: -net,
				dispatch: -net,
			});
		blocks.sort(
			(a, b) =>
				a.cost - b.cost ||
				Number(a.carrier === IMPORTS) - Number(b.carrier === IMPORTS) ||
				a.name.localeCompare(b.name),
		);
		return {
			bus,
			blocks,
			price,
			load: at(loads?.values.get(bus), step) ?? null,
			exports: Math.max(0, net),
		};
	});
	const stamp = frame.plays ? frame.starts[frame.step] : undefined;
	const hourly = (snapshotStep(period) ?? 0) < 86_400_000;
	const when =
		stamp === undefined
			? t`Mean over the map's window`
			: formatLabel(i18n, period[stamp] ?? "", {
					hour: frame.resolution === "as-modelled" && hourly,
				});
	const carriers = [
		...new Set(
			facets.flatMap(({ blocks }) =>
				blocks.flatMap((block) =>
					block.carrier === IMPORTS ? [] : [block.carrier],
				),
			),
		),
	];
	const imports = facets.some(({ blocks }) =>
		blocks.some(({ carrier }) => carrier === IMPORTS),
	);
	const costUnit = costs?.unit ?? "";
	const following = card.buses === null;

	let grid: ReactNode;
	if (failed)
		grid = (
			<ChartCardState>{t`The merit order could not be read`}</ChartCardState>
		);
	else if (map.data && picked.length === 0)
		grid = (
			<ChartCardState>
				{following
					? t`No bus with a generator is in the map's view`
					: t`No bus to show: search for buses to show them`}
			</ChartCardState>
		);
	else if (answers.some((answer) => answer === undefined) || !scales)
		grid = <ChartCardState>{t`Loading…`}</ChartCardState>;
	else
		grid = (
			<div>
				<div className="grid grid-cols-2 gap-3">
					{facets.map((facet) => (
						<MeritFacet
							key={facet.bus}
							facet={facet}
							top={scales.top}
							bottom={scales.bottom}
							width={scales.widths.get(facet.bus) ?? 1}
							colourOf={colourOf}
							costUnit={costUnit}
							onHide={onChange && (() => hideThese([facet.bus]))}
						/>
					))}
				</div>
				{onChange && following && (
					<div className="flex gap-2 pt-3">
						<Button
							variant="outline"
							size="xs"
							onClick={() => onChange({ count: card.count + MERIT_COLUMNS })}
						>
							<PlusIcon />
							{t`Add a row`}
						</Button>
						{card.count > MERIT_COLUMNS && (
							<Button
								variant="ghost"
								size="xs"
								onClick={() => onChange({ count: card.count - MERIT_COLUMNS })}
							>
								<MinusIcon />
								{t`Remove a row`}
							</Button>
						)}
					</div>
				)}
			</div>
		);

	return (
		<div className="flex flex-col gap-2 px-4 pt-2 pb-3">
			{onChange && (
				<div className="flex shrink-0 flex-col gap-1.5">
					<div className="flex flex-wrap items-center gap-2">
						<div className="relative min-w-40 flex-1">
							<SearchIcon
								aria-hidden
								className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
							/>
							<Input
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								placeholder={t`Search buses`}
								aria-label={t`Search buses`}
								className="h-7 ps-7 text-xs"
							/>
						</div>
						{query && (
							<>
								<Button
									size="xs"
									disabled={kept.length === 0}
									onClick={showThese}
								>
									{t`Show these charts`}
								</Button>
								<Button
									variant="outline"
									size="xs"
									disabled={kept.length === 0}
									onClick={addThese}
								>
									{t`Add these charts`}
								</Button>
								<Button
									variant="outline"
									size="xs"
									disabled={matches.length === 0}
									onClick={() => hideThese(matches)}
								>
									<EyeOffIcon />
									{t`Hide these charts`}
								</Button>
							</>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
						{query && (
							<span className="tabular-nums">
								{matches.length > MAX_PINNED
									? t`${plural(matches.length, { one: "# bus matches", other: "# buses match" })}; the first ${MAX_PINNED} are shown or added`
									: t`${plural(matches.length, { one: "# bus matches", other: "# buses match" })}`}
							</span>
						)}
						{!following && (
							<span className="flex items-center gap-1">
								{t`${plural(picked.length, { one: "# bus you picked", other: "# buses you picked" })}`}
								<Button
									variant="link"
									size="xs"
									className="h-auto px-0 text-xs"
									onClick={() => onChange({ buses: null })}
								>
									{t`Follow the map`}
								</Button>
							</span>
						)}
						{card.hidden.length > 0 && (
							<span className="flex items-center gap-1">
								{t`${plural(card.hidden.length, { one: "# bus hidden", other: "# buses hidden" })}`}
								<Button
									variant="link"
									size="xs"
									className="h-auto px-0 text-xs"
									onClick={() => onChange({ hidden: [] })}
								>
									{t`Show them`}
								</Button>
							</span>
						)}
					</div>
				</div>
			)}
			{grid}
			<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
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
				{imports && (
					<span className="flex items-center gap-1">
						<span
							aria-hidden
							className="size-2.5 rounded-xs bg-muted-foreground/50"
						/>
						{t`Imports`}
					</span>
				)}
				<span className="flex items-center gap-1">
					<span
						aria-hidden
						className="h-0 w-3 border-foreground border-t border-dashed"
					/>
					{t`Price`}
				</span>
				<span className="flex items-center gap-1">
					<span aria-hidden className="h-3 w-0 border-foreground border-s-2" />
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

/** About `count` round values from `low` to `high`, 0 among them when the range holds it. */
export function niceTicks(low: number, high: number, count = 4): number[] {
	const span = high - low;
	if (!(span > 0)) return [low];
	const rough = span / count;
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = [1, 2, 2.5, 5, 10]
		.map((factor) => factor * power)
		.reduce((best, each) =>
			Math.abs(each - rough) < Math.abs(best - rough) ? each : best,
		);
	const ticks: number[] = [];
	for (
		let tick = Math.ceil(low / step) * step;
		tick <= high + step * 1e-9;
		tick += step
	)
		ticks.push(Math.round(tick / step) * step);
	return ticks;
}

const percent = (value: number) => `${Math.min(100, Math.max(0, value))}%`;

function MeritFacet({
	facet,
	top,
	bottom,
	width,
	colourOf,
	costUnit,
	onHide,
}: {
	facet: Facet;
	top: number;
	bottom: number;
	width: number;
	colourOf: (carrier: string) => string;
	costUnit: string;
	onHide?: () => void;
}) {
	const { t, i18n } = useLingui();
	const number = (value: number) =>
		i18n.number(value, {
			maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1,
		});
	// Each is a share of the plot: across from its left edge, up from its floor.
	const x = (mw: number) => (mw / width) * 100;
	const y = (cost: number) => ((cost - bottom) / (top - bottom || 1)) * 100;
	const zero = y(0);
	const ticks = niceTicks(bottom, top);
	const axisNumber = (value: number) =>
		i18n.number(value, {
			notation: Math.abs(value) >= 10_000 ? "compact" : "standard",
			maximumFractionDigits: 1,
		});
	const [hover, setHover] = useState<{ name: string; x: number; y: number }>();
	const plot = useRef<HTMLDivElement>(null);
	const show = (name: string, clientX: number, clientY: number) => {
		const box = plot.current?.getBoundingClientRect();
		if (box) setHover({ name, x: clientX - box.left, y: clientY - box.top });
	};
	let left = 0;
	const blocks = facet.blocks.map((block) => {
		const from = left;
		left += block.available;
		return { ...block, from };
	});
	return (
		<figure className="relative flex h-48 min-w-0 flex-col gap-1">
			<figcaption className="flex min-w-0 items-center justify-between gap-2 text-xs">
				<span className="truncate font-medium" title={facet.bus}>
					{facet.bus}
				</span>
				<span className="ms-auto shrink-0 text-muted-foreground tabular-nums">
					{facet.price === null ? "" : `${number(facet.price)} ${costUnit}`}
				</span>
				{onHide && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t`Hide ${facet.bus}`}
						title={t`Hide this chart`}
						onClick={onHide}
					>
						<XIcon />
					</Button>
				)}
			</figcaption>
			<div className="flex min-h-0 flex-1 gap-1.5">
				<div
					aria-hidden
					className="relative w-9 shrink-0 text-end text-muted-foreground text-xs tabular-nums"
				>
					{ticks.map((tick) => (
						<span
							key={tick}
							className="absolute end-0 translate-y-1/2 leading-none"
							style={{ bottom: percent(y(tick)) }}
						>
							{axisNumber(tick)}
						</span>
					))}
				</div>
				<div
					ref={plot}
					className="relative min-h-0 flex-1 rounded-sm bg-muted/40"
				>
					{ticks.map((tick) => (
						<div
							key={tick}
							aria-hidden
							className={cn(
								"absolute inset-x-0 border-t",
								tick === 0 ? "border-border" : "border-border/50",
							)}
							style={{ bottom: percent(y(tick)) }}
						/>
					))}
					{blocks.map((block) => {
						const imported = block.carrier === IMPORTS;
						const colour = imported ? undefined : colourOf(block.carrier);
						const floor = Math.min(zero, y(block.cost));
						const height = Math.abs(y(block.cost) - zero);
						const label = imported
							? t`Imports, ${number(block.dispatch)} MW`
							: t`${block.name}, ${block.carrier}: ${number(block.dispatch)} MW at ${number(block.cost)} ${costUnit}`;
						return (
							<button
								key={block.name}
								type="button"
								aria-label={label}
								onMouseMove={(event) =>
									show(block.name, event.clientX, event.clientY)
								}
								onMouseLeave={() => setHover(undefined)}
								onFocus={(event) => {
									const box = event.currentTarget.getBoundingClientRect();
									show(block.name, box.left + box.width / 2, box.top);
								}}
								onBlur={() => setHover(undefined)}
								className={cn(
									"absolute min-h-0.5 min-w-px cursor-default overflow-hidden border outline-none focus-visible:ring-2 focus-visible:ring-ring",
									imported && "border-muted-foreground bg-muted-foreground/50",
									hover !== undefined &&
										hover.name !== block.name &&
										"opacity-50",
								)}
								style={{
									left: percent(x(block.from)),
									width: percent(x(block.available)),
									bottom: percent(floor),
									height: percent(height),
									...(colour && {
										borderColor: colour,
										backgroundColor: `color-mix(in srgb, ${colour} 25%, transparent)`,
									}),
								}}
							>
								{!imported && (
									<span
										aria-hidden
										className="absolute inset-y-0 start-0"
										style={{
											width: percent(
												(Math.min(block.dispatch, block.available) /
													(block.available || 1)) *
													100,
											),
											backgroundColor: colour,
										}}
									/>
								)}
							</button>
						);
					})}
					{facet.price !== null && (
						<div
							aria-hidden
							className="pointer-events-none absolute inset-x-0 border-foreground border-t border-dashed"
							style={{ bottom: percent(y(facet.price)) }}
						/>
					)}
					{facet.load !== null && facet.load > 0 && (
						<div
							aria-hidden
							className="pointer-events-none absolute inset-y-0 border-foreground border-s-2"
							style={{ left: percent(x(facet.load)) }}
						/>
					)}
					{hover && (
						<MeritFacetTooltip
							facet={facet}
							name={hover.name}
							x={hover.x}
							y={hover.y}
							right={hover.x > (plot.current?.clientWidth ?? 0) / 2}
							colourOf={colourOf}
							costUnit={costUnit}
							number={number}
						/>
					)}
				</div>
			</div>
			<div className="flex justify-between gap-2 ps-10.5 text-muted-foreground text-xs tabular-nums">
				<span className="truncate">
					{[
						facet.load === null ? "" : t`Demand ${number(facet.load)} MW`,
						facet.exports > 0 ? t`exports ${number(facet.exports)} MW` : "",
					]
						.filter(Boolean)
						.join(" · ")}
				</span>
				<span className="shrink-0">{t`${number(width)} MW`}</span>
			</div>
		</figure>
	);
}

function MeritFacetTooltip({
	facet,
	name,
	x,
	y,
	right,
	colourOf,
	costUnit,
	number,
}: {
	facet: Facet;
	name: string;
	x: number;
	y: number;
	right: boolean;
	colourOf: (carrier: string) => string;
	costUnit: string;
	number: (value: number) => string;
}) {
	const { t } = useLingui();
	// Read from the facet at each render, so the numbers move with the map's step.
	const block = facet.blocks.find((each) => each.name === name);
	if (!block) return null;
	const imported = block.carrier === IMPORTS;
	const price = facet.price === null ? undefined : number(facet.price);
	const unit = (value: string) => (costUnit ? `${value} ${costUnit}` : value);
	const technology = facet.blocks.filter(
		({ carrier }) => carrier === block.carrier,
	);
	const technologySupply = technology.reduce(
		(total, { dispatch }) => total + dispatch,
		0,
	);
	const technologyName = block.carrier || t`No carrier`;
	const rows: [string, string][] = imported
		? [
				[t`Supplying`, t`${number(block.dispatch)} MW`],
				...(price
					? [[t`Price at the bus`, unit(price)] as [string, string]]
					: []),
			]
		: [
				[
					t`Supplying`,
					t`${number(block.dispatch)} of ${number(block.available)} MW available`,
				],
				[t`Bid (marginal cost)`, unit(number(block.cost))],
				...(price
					? [[t`Price received`, unit(price)] as [string, string]]
					: []),
				...(technology.length > 1
					? [
							[
								t`All ${technologyName} here`,
								t`${number(technologySupply)} MW from ${technology.length} units`,
							] as [string, string],
						]
					: []),
			];
	return (
		<div
			role="tooltip"
			className={cn(
				"pointer-events-none absolute z-10 w-max max-w-64 rounded-md border bg-popover px-2.5 py-2 text-popover-foreground text-xs shadow-float",
				right && "-translate-x-full",
			)}
			style={{ left: right ? x - 8 : x + 12, top: y + 16 }}
		>
			<p className="flex items-center gap-1.5 font-medium">
				<span
					aria-hidden
					className={cn(
						"size-2.5 shrink-0 rounded-xs",
						imported && "bg-muted-foreground/50",
					)}
					style={
						imported ? undefined : { backgroundColor: colourOf(block.carrier) }
					}
				/>
				{imported ? t`Imports into ${facet.bus}` : block.name}
			</p>
			{!imported && <p className="text-muted-foreground">{technologyName}</p>}
			<dl className="mt-1.5 flex flex-col gap-0.5 tabular-nums">
				{rows.map(([term, value]) => (
					<div key={term} className="flex justify-between gap-3">
						<dt className="text-muted-foreground">{term}</dt>
						<dd className="text-end">{value}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}
