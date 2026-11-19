import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import {
	getGetNetworkMapQueryOptions,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import { MapView } from "@/features/map/map-view";
import { drawNetwork } from "@/features/map/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";

export function mapPageQueryOptions(
	project: string,
	name: string,
	version: string,
) {
	return getGetNetworkMapQueryOptions(
		project,
		name,
		{ version },
		{ query: { staleTime: "static" } },
	);
}

export function MapPage({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
}) {
	const { t } = useLingui();
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name),
		enabled: version === undefined,
	});
	const at = version ?? network.data?.version_id ?? undefined;
	const map = useQuery({
		...mapPageQueryOptions(project, name, at ?? ""),
		enabled: at !== undefined,
	});
	const drawn = useMemo(
		() => (map.data === undefined ? null : drawNetwork(map.data)),
		[map.data],
	);
	if (isApiNotFound(map.error)) throw notFound();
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
		return (
			<div className="flex flex-1 items-center justify-center p-6">
				<ReadFailed error={map.error} onRetry={() => map.refetch()} />
			</div>
		);
	}
	if (map.data.buses.name.length === 0)
		return <MapPageEmpty title={t`This network has no buses`} />;
	if (drawn.bounds === null)
		return <MapPageEmpty title={t`This network's buses have no coordinates`} />;
	return <MapView drawn={drawn} project={project} name={name} />;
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
