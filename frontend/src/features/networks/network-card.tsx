import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { MapRef } from "@vis.gl/react-maplibre";
import {
	Component,
	lazy,
	type ReactNode,
	Suspense,
	useMemo,
	useRef,
	useState,
} from "react";
import { FIT_MAX_ZOOM, type MapKind } from "@/features/map/constants";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import {
	type Network as DrawnNetwork,
	drawNetwork,
	hasCoordinates,
} from "@/features/map/network";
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
	const { t, i18n } = useLingui();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const counts = network.component_counts ?? {};
	const buses = counts.buses ?? 0;
	const options = networkMapQueryOptions(
		network.project,
		network.name,
		version ?? network.version_id ?? undefined,
	);
	const map = useQuery({
		...options,
		enabled: buses > 0,
		placeholderData: (previous, query) =>
			version === undefined && query?.queryKey[0] === options.queryKey[0]
				? keepPreviousData(previous)
				: undefined,
	});
	const drawn = useMemo(
		() =>
			map.data === undefined
				? null
				: drawNetwork(map.data, {
						count: (count) => i18n.number(count),
						buses: (count) =>
							t`${plural(count, { one: "# bus", other: "# buses" })}`,
					}),
		[map.data, i18n, t],
	);
	const [noWebGL, setNoWebGL] = useState(false);
	if (
		buses === 0 &&
		!types.data?.items.some((type) => type.url_token === "buses")
	)
		return null;
	const branches =
		(counts.lines ?? 0) + (counts.links ?? 0) + (counts.transformers ?? 0);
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
	if (buses === 0)
		body = text(
			<>
				<p className="text-sm text-foreground">{t`No buses yet.`}</p>
				{version === undefined && (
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
	else if (map.error !== null || noWebGL) body = text(countsLine);
	else if (drawn === null) body = skeleton;
	else if (drawn.bounds === null)
		body = text(
			<>
				<p className="text-sm text-foreground">
					{map.data !== undefined && hasCoordinates(map.data)
						? t`This network's coordinates are not longitude and latitude`
						: t`This network's buses have no coordinates`}
				</p>
				{countsLine}
			</>,
		);
	else
		body = (
			<MapChunkBoundary fallback={text(countsLine)}>
				<Suspense fallback={skeleton}>
					<NetworkCardMap
						key={`${network.project}/${network.name}/${version ?? ""}`}
						network={drawn}
						link={tabs.map}
						counts={countsText}
						onNoWebGL={() => setNoWebGL(true)}
					/>
				</Suspense>
			</MapChunkBoundary>
		);

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Network`}</CardTitle>
				<CardAction>
					<Link
						{...tabs.map}
						className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand-hover underline-offset-4 hover:underline"
					>
						{t`Open map`}
						<ArrowRight className="size-3.25" />
					</Link>
				</CardAction>
			</CardHeader>
			{body}
		</Card>
	);
}

class MapChunkBoundary extends Component<
	{ fallback: ReactNode; children: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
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
