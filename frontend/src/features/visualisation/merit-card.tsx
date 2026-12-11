import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { DAY, formatLabel, snapshotStep } from "@/components/chart/time";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { rowsFor } from "@/features/visualisation/grid";
import { MapCardTimeline } from "@/features/visualisation/map-card";
import { MeritFacet } from "@/features/visualisation/merit-facet";
import {
	type BusUnits,
	busesWithUnits,
	IMPORTS,
	MAX_PINNED,
	MERIT_COLUMNS,
	MERIT_LEAST_ROWS,
	PAN_PAUSE,
	pickMeritBuses,
	rankBuses,
} from "@/features/visualisation/merit-order";
import type { MeritCard as MeritCardModel } from "@/features/visualisation/model";
import {
	type LinkedMapFrame,
	useLinkedMap,
	useSharedTimeline,
} from "@/features/visualisation/use-linked-map";
import { useMapPlayback } from "@/features/visualisation/use-map-playback";
import { useMeritOrder } from "@/features/visualisation/use-merit-order";
import { useDebounced } from "@/hooks/use-debounced";
import { Button } from "@/ui/button";
import {
	ChartColumn,
	EyeOffIcon,
	MinusIcon,
	PlusIcon,
	SearchIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";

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

const NO_TRACE: number[] = [];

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

function MeritFacets({
	network,
	frame: mapFrame,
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
	// Linked, it shows its map's step, which the dock moves; unlinked, it plays the map's
	// steps on a timeline of its own.
	const { linked } = useSharedTimeline(`${project}/${name}`);
	const period = network.timesteps ?? [];
	const own = useMapPlayback({
		steps: mapFrame.starts.length,
		starts: mapFrame.starts,
		window: mapFrame.window,
		frame: [mapFrame.window, mapFrame.resolution],
		seen: true,
		link: null,
	});
	const frame =
		linked || !mapFrame.plays ? mapFrame : { ...mapFrame, step: own.step };
	const ownStamp = mapFrame.starts[own.step];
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
		const chosen =
			card.buses === null
				? pickMeritBuses(
						frame.network,
						map.data,
						bounds,
						card.count,
						card.hidden,
					).map(({ bus }) => bus)
				: card.buses;
		return [...new Set([...chosen, ...card.added])]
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
			added: card.added.filter((bus) => !hide.includes(bus)),
		});
		setSearch("");
	};

	const {
		failed,
		loading,
		scales,
		facets,
		colourOf,
		costUnit,
		when,
		carriers,
		imports,
	} = useMeritOrder(network, frame, picked);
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
	else if (loading || !scales)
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
									onClick={() => onChange({ buses: null, added: [] })}
								>
									{t`Follow the map`}
								</Button>
							</span>
						)}
						{card.added.length > 0 && (
							<span className="flex items-center gap-1">
								{t`${plural(card.added.length, { one: "# bus added from the map", other: "# buses added from the map" })}`}
								<Button
									variant="link"
									size="xs"
									className="h-auto px-0 text-xs"
									onClick={() => onChange({ added: [] })}
								>
									{t`Remove them`}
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
			{!linked && mapFrame.plays && mapFrame.starts.length > 0 && (
				<MapCardTimeline
					compact={false}
					step={own.step}
					steps={mapFrame.starts.length}
					running={own.running}
					trace={NO_TRACE}
					stamp={
						ownStamp === undefined
							? ""
							: formatLabel(i18n, period[ownStamp] ?? "", {
									hour:
										mapFrame.resolution === "as-modelled" &&
										(snapshotStep(period) ?? DAY) < DAY,
								})
					}
					onRun={own.toggle}
					onStep={own.goTo}
					speed={own.speed}
					onSpeed={own.setSpeed}
				/>
			)}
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
							className="size-2.5 rounded-xs"
							style={{ backgroundColor: colourOf(IMPORTS) }}
						/>
						{t`Imports`}
					</span>
				)}
				<span className="flex items-center gap-1">
					<span aria-hidden className="h-0 w-3 border-foreground border-t" />
					{t`Price`}
				</span>
				<span className="flex items-center gap-1">
					<span
						aria-hidden
						className="h-4 w-0 border-foreground border-s-4 border-dashed"
					/>
					{t`Demand`}
				</span>
			</div>
		</div>
	);
}
