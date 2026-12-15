import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { MapRef } from "@vis.gl/react-maplibre";
import { lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { ErrorBoundary } from "@/components/error-boundary";
import { draftKey } from "@/features/drafts/store";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import {
	type SaveSettled,
	useSaveVersion,
} from "@/features/drafts/use-save-version";
import { FIT_MAX_ZOOM, type MapKind } from "@/features/map/constants";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import {
	type Network as DrawnNetwork,
	hasCoordinates,
} from "@/features/map/network";
import { useDraftMap } from "@/features/map/use-draft-map";
import { useDrawnMap } from "@/features/map/use-drawn-map";
import { useMapDrawing } from "@/features/map/use-map-drawing";
import { fitPadding } from "@/features/map/utils";
import { componentTypeLink, tabLinks } from "@/features/shell/tab-links";
import { buttonVariants } from "@/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight, Plus } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const MapCanvas = lazy(() =>
	import("@/features/map/map-canvas").then(({ MapCanvas }) => ({
		default: MapCanvas,
	})),
);

const NO_KINDS_HIDDEN = new Set<MapKind>();

export function NetworkCard({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t } = useLingui();
	const writes = useDraftAccess() === "writer";
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const counts = network.component_counts ?? {};
	const savedBuses = counts.buses ?? 0;
	const options = networkMapQueryOptions(
		network.project,
		network.name,
		version ?? network.version_id ?? undefined,
	);
	const map = useQuery({
		...options,
		enabled: savedBuses > 0,
		placeholderData: (previous, query) =>
			version === undefined && query?.queryKey[0] === options.queryKey[0]
				? keepPreviousData(previous)
				: undefined,
	});
	const drawsBuses =
		types.data?.items.some((type) => type.url_token === "buses") === true;
	const draft = useDraftMap(
		network.project,
		network.name,
		version === undefined && (savedBuses > 0 || drawsBuses),
	);
	const { source, drawn } = useDrawnMap(map.data, draft);
	const draftedMap = draft.status === "drafted" ? draft.data.map : undefined;
	const view = `${network.project}/${network.name}/${version ?? ""}`;
	const saveKey = draftKey(network.project, network.name);
	const saving = useSaveVersion((state) => state.saving === saveKey);
	const wrote = useSaveVersion((state) => state.wrote[saveKey]);
	const [last, setLast] = useState<{
		view: string;
		drawn: DrawnNetwork;
		version: string;
		buses: number;
		branches: number;
		wrote: SaveSettled | undefined;
		lonLat: boolean;
	}>();
	const [noWebGL, setNoWebGL] = useState(false);
	// Save clears the draft before the network reaches the version it wrote, so the
	// draft's drawing stays until a map of another version can be drawn, or the network
	// reads no buses.
	const held =
		last !== undefined &&
		last.view === view &&
		(last.buses > 0 || savedBuses > 0) &&
		(saving || (wrote !== last.wrote && wrote?.version != null)) &&
		(source === undefined
			? map.error === null
			: source.version_id === last.version);
	// Save leaves the network's counts as they were until it is read again.
	const counted =
		draftedMap ??
		(wrote?.version != null && source?.version_id === wrote.version
			? source
			: undefined);
	const shown = held
		? last
		: {
				drawn,
				buses: counted?.buses.name.length ?? savedBuses,
				branches:
					counted === undefined
						? (counts.lines ?? 0) +
							(counts.links ?? 0) +
							(counts.transformers ?? 0)
						: counted.lines.name.length +
							counted.links.name.length +
							counted.transformers.name.length,
			};
	if (
		!held &&
		draftedMap !== undefined &&
		drawn !== null &&
		(last?.view !== view ||
			last.drawn !== drawn ||
			last.version !== draftedMap.version_id ||
			last.buses !== shown.buses ||
			last.branches !== shown.branches ||
			last.wrote !== wrote)
	)
		setLast({
			view,
			drawn,
			version: draftedMap.version_id,
			buses: shown.buses,
			branches: shown.branches,
			wrote,
			lonLat: source !== undefined && hasCoordinates(source),
		});
	// A draft that cannot be drawn or is gone keeps no snapshot, so a later Save holds
	// only the drawing of the draft it saves.
	else if (
		last !== undefined &&
		!held &&
		!saving &&
		draftedMap === undefined &&
		draft.status !== "pending"
	)
		setLast(undefined);
	const { buses, branches } = shown;
	if (buses === 0 && savedBuses === 0 && !drawsBuses) return null;
	const tabs = tabLinks(network.project, network.name, version ?? null);
	const countsText = t`${plural(buses, { one: "# bus", other: "# buses" })} · ${plural(branches, { one: "# branch", other: "# branches" })}`;
	const countsLine = (
		<p className="text-sm text-foreground-secondary tabular-nums">
			{countsText}
		</p>
	);
	const text = (children: ReactNode) => (
		<CardContent className="flex min-h-32 flex-col items-center justify-center gap-1 text-center">
			{children}
		</CardContent>
	);
	const skeleton = (
		<div role="status" aria-label={t`Loading the map`} className="h-95">
			<Skeleton className="size-full rounded-none bg-foreground/8" />
		</div>
	);

	let body: ReactNode;
	const drawsSaved = draft.status === "saved" || draft.status === "stale";
	if (
		!held &&
		(draft.status === "failed" ||
			(drawsSaved && savedBuses > 0 && map.error !== null))
	)
		body = text(countsLine);
	else if (buses === 0 && draft.status !== "pending")
		body = text(
			<>
				<p className="text-sm text-foreground">{t`No buses yet.`}</p>
				{writes && (
					<Link
						{...componentTypeLink(network.project, network.name, null, "buses")}
						search={{ add: true }}
						className={buttonVariants({
							variant: "outline",
							size: "sm",
							className: "mt-2",
						})}
					>
						<Plus />
						{t`Add bus`}
					</Link>
				)}
			</>,
		);
	else if (noWebGL) body = text(countsLine);
	else if (shown.drawn === null) body = skeleton;
	else if (shown.drawn.bounds === null)
		body = text(
			<>
				<p className="text-sm text-foreground">
					{(held ? last.lonLat : source !== undefined && hasCoordinates(source))
						? t`This network's coordinates are not longitude and latitude`
						: t`This network's buses have no coordinates`}
				</p>
				{countsLine}
			</>,
		);
	else
		body = (
			<ErrorBoundary fallback={() => text(countsLine)}>
				<Suspense fallback={skeleton}>
					<NetworkCardMap
						key={`${network.project}/${network.name}/${version ?? ""}`}
						network={shown.drawn}
						link={tabs.map}
						counts={countsText}
						onNoWebGL={() => setNoWebGL(true)}
					/>
				</Suspense>
			</ErrorBoundary>
		);

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Network`}</CardTitle>
				<CardAction>
					<Link
						{...tabs.map}
						className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
					>
						{t`Open map`}
						<ArrowRight className="size-3.5" />
					</Link>
				</CardAction>
			</CardHeader>
			{body}
		</Card>
	);
}

function NetworkCardMap({
	network,
	link,
	counts,
	onNoWebGL,
}: {
	network: DrawnNetwork;
	link: ReturnType<typeof tabLinks>["map"];
	counts: string;
	onNoWebGL: () => void;
}) {
	const { t } = useLingui();
	const map = useRef<MapRef | null>(null);
	const pane = useRef<HTMLDivElement | null>(null);
	const loaded = useRef(false);
	const [zoom, setZoom] = useState(0);
	const [basemapFailed, setBasemapFailed] = useState(false);
	const { drawn } = useMapDrawing({
		network,
		zoom,
		hidden: NO_KINDS_HIDDEN,
		selection: null,
		filterFade: null,
		tabType: null,
	});
	return (
		<div ref={pane} className="relative isolate h-95">
			<MapCanvas
				map={map}
				basemap={{ attempt: 0, failed: basemapFailed }}
				bounds={network.bounds ?? undefined}
				fitOptions={() => ({
					padding: fitPadding(
						pane.current?.clientWidth ?? 0,
						pane.current?.clientHeight ?? 0,
					),
					maxZoom: FIT_MAX_ZOOM,
				})}
				drawn={drawn}
				live={null}
				onZoom={setZoom}
				onLoad={() => {
					loaded.current = true;
				}}
				onError={(event) => {
					if (event.error?.name === "GPUInitializationError") onNoWebGL();
					else if (!loaded.current) setBasemapFailed(true);
				}}
				interactive={false}
				attribution="bottom-right"
			/>
			<Link
				{...link}
				aria-label={t`Open the map`}
				className="absolute inset-0 z-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
			/>
			<span className="pointer-events-none absolute start-3 bottom-2.5 z-2 rounded-sm bg-card/85 px-2 py-0.5 text-xs text-foreground-secondary tabular-nums backdrop-blur">
				{counts}
			</span>
		</div>
	);
}
