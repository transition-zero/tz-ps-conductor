import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import { MapView } from "@/features/map/map-view";
import { drawNetwork, networkMapQueryOptions } from "@/features/map/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound, problemOf } from "@/lib/errors";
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
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name),
		enabled: version === undefined,
	});
	const at = version ?? network.data?.version_id ?? undefined;
	const options = networkMapQueryOptions(project, name, at);
	const map = useQuery({
		...options,
		enabled: version !== undefined || network.data !== undefined,
		// Only on the current version's route, and only from the same network: an
		// earlier version or another network must not open fitted to this one.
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
	if (isApiNotFound(map.error)) throw notFound();
	if (version === undefined && network.data === undefined) {
		if (network.error === null) return null;
		return (
			<MapPageFailed error={network.error} onRetry={() => network.refetch()} />
		);
	}
	if (map.data === undefined || drawn === null) {
		if (map.error === null) return null;
		const problem = problemOf(map.error);
		if (problem?.type === "/problems/map-not-supported")
			return (
				<MapPageEmpty
					title={t`Maps are available for PyPSA networks`}
					detail={problem.detail}
				/>
			);
		return <MapPageFailed error={map.error} onRetry={() => map.refetch()} />;
	}
	if (map.data.buses.name.length === 0)
		return <MapPageEmpty title={t`This network has no buses`} />;
	if (drawn.bounds === null)
		return <MapPageEmpty title={t`This network's buses have no coordinates`} />;
	return (
		<MapView
			key={`${project}/${name}/${version ?? ""}`}
			network={drawn}
			project={project}
			name={name}
			version={map.data.version_id}
			pinned={version}
			selected={selected}
			onSelect={onSelect}
		/>
	);
}

export function MapPageFailed({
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

export function MapPageEmpty({
	title,
	detail,
}: {
	title: string;
	detail?: string;
}) {
	return (
		<Empty className="pb-24">
			<EmptyHeader>
				<EmptyTitle>{title}</EmptyTitle>
				{detail && <EmptyDescription>{detail}</EmptyDescription>}
			</EmptyHeader>
		</Empty>
	);
}
