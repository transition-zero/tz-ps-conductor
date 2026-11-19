import { useQuery } from "@tanstack/react-query";
import { notFound, useNavigate } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { CompareVersions } from "@/features/history/compare-versions";
import {
	type HistorySearch,
	pairSearch,
	pickVersion,
	resolvePair,
} from "@/features/history/utils";
import { VersionPanel } from "@/features/history/version-panel";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { isApiNotFound } from "@/lib/errors";

export function HistoryPage({
	project,
	name,
	search,
}: {
	project: string;
	name: string;
	search: HistorySearch;
}) {
	const navigate = useNavigate();
	const versions = useNetworkVersions(project, name);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	if (isApiNotFound(network.error)) throw notFound();
	const items = versions.data?.items;
	const current = network.data?.version_id ?? undefined;
	const pair = resolvePair(search, items ?? [], current);
	// Oldest first. A pick the URL brought counts as older than any made here, Base first.
	const [order, setOrder] = useState<string[]>([]);
	const live = [pair.from, pair.to].filter((id) => id !== null);
	const aged = [
		...live.filter((id) => !order.includes(id)),
		...order.filter((id) => live.includes(id)),
	];

	const pick = (id: string) => {
		const next = pickVersion(pair, aged[0] ?? null, id);
		const kept = [next.from, next.to];
		setOrder([
			...aged.filter((each) => each !== id && kept.includes(each)),
			...(kept.includes(id) ? [id] : []),
		]);
		void navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: pairSearch(next),
			replace: true,
		});
	};

	return (
		<div className="flex flex-1 flex-col gap-3 p-3 lg:flex-row">
			<VersionPanel
				items={items}
				error={versions.error}
				onRetry={() => void versions.refetch()}
				current={current}
				pair={pair}
				onPick={pick}
			/>
			<CompareVersions
				project={project}
				name={name}
				items={items}
				current={current}
				pair={pair}
			/>
		</div>
	);
}
