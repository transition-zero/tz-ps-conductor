import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import { useInspector } from "@/features/inspector/use-inspector";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { MapView } from "@/features/map/map-view";
import { drawNetwork, type Network } from "@/features/map/network";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound } from "@/lib/errors";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";

export function MapPage({
	project,
	name,
	version,
	selected,
	onSelect,
}: {
	project: string;
	name: string;
	version?: string;
	selected?: string;
	onSelect: (selected: string | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	// Asked at the version the tab draws, because an earlier version can name another
	// framework, and the framework decides which empty state to draw.
	const network = useQuery(
		getGetNetworkQueryOptions(
			project,
			name,
			version === undefined ? undefined : { version },
		),
	);
	// A framework declaring no buses has nothing for a map to draw, which the read itself
	// can only report as an unknown component type.
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	const drawsBuses = types.data?.items.some(
		(type) => type.url_token === "buses",
	);
	const at = version ?? network.data?.version_id ?? undefined;
	const options = networkMapQueryOptions(project, name, at);
	const map = useQuery({
		...options,
		enabled: version !== undefined || network.data !== undefined,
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
	const view = `${project}/${name}/${version ?? ""}`;
	const drawable =
		map.data !== undefined &&
		drawn !== null &&
		map.data.buses.name.length > 0 &&
		drawn.bounds !== null
			? { view, network: drawn, version: map.data.version_id }
			: null;
	const [last, setLast] = useState<{
		view: string;
		network: Network;
		version: string;
	}>();
	if (
		drawable !== null &&
		(last?.view !== view ||
			last.network !== drawable.network ||
			last.version !== drawable.version)
	)
		setLast(drawable);
	// While the inspector holds input, a refresh that leaves nothing to draw, whose
	// version is not found or whose read fails keeps the last map, so the input stays;
	// Apply waits, the rows being of a version passed.
	const unsaved = useInspector((state) => state.unsaved);
	const kept = drawable === null && unsaved && last?.view === view;
	const shown = drawable ?? (kept ? last : undefined);
	if (!kept && (isApiNotFound(map.error) || isApiNotFound(network.error)))
		throw notFound();
	if (shown !== undefined)
		return (
			<MapView
				key={view}
				network={shown.network}
				project={project}
				name={name}
				version={shown.version}
				pinned={version}
				selected={selected}
				onSelect={onSelect}
				onRefreshRetry={
					kept && map.error !== null ? () => void map.refetch() : undefined
				}
			/>
		);
	if (network.data === undefined) {
		if (network.error === null) return null;
		return (
			<MapPageFailed error={network.error} onRetry={() => network.refetch()} />
		);
	}
	if (drawsBuses === false)
		return (
			<MapPageEmpty
				title={t`Maps are available for PyPSA networks`}
				detail={t`This network's framework describes no buses to draw.`}
			/>
		);
	// The columns read refuses a framework that declares none of the types it names, so
	// its error says nothing until the framework's own types answer which state to draw.
	// Only a framework that declares buses draws a map today, so that is what is checked.
	if (drawsBuses === undefined) {
		if (types.error === null) return null;
		return (
			<MapPageFailed error={types.error} onRetry={() => types.refetch()} />
		);
	}
	if (map.data === undefined || drawn === null) {
		if (map.error === null) return null;
		return <MapPageFailed error={map.error} onRetry={() => map.refetch()} />;
	}
	if (map.data.buses.name.length === 0)
		return <MapPageEmpty title={t`This network has no buses`} />;
	return <MapPageEmpty title={t`This network's buses have no coordinates`} />;
}

function MapPageFailed({
	error,
	onRetry,
}: {
	error: unknown;
	onRetry: () => void;
}) {
	return (
		<div className="flex flex-1 items-center justify-center p-6">
			<ReadFailed error={error} onRetry={onRetry} />
		</div>
	);
}

function MapPageEmpty({ title, detail }: { title: string; detail?: string }) {
	return (
		<Empty className="pb-24">
			<EmptyHeader>
				<EmptyTitle>{title}</EmptyTitle>
				{detail && <EmptyDescription>{detail}</EmptyDescription>}
			</EmptyHeader>
		</Empty>
	);
}
