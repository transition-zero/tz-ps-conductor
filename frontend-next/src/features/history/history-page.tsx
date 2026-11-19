import { useQuery } from "@tanstack/react-query";
import { notFound, useNavigate, useParams } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { CompareVersions } from "@/features/history/compare-versions";
import {
	type HistorySearch,
	isPinned,
	type Pair,
	pairSearch,
	pickVersion,
	pinnedPair,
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
	const networkFailed = network.isError ? network.error : null;
	const pinned = isPinned(search);
	const pair = pinned
		? pinnedPair(search)
		: resolvePair(search, items ?? [], current);
	// Oldest first. A pick the URL brought counts as older than any made here, Base first.
	const [order, setOrder] = useState<string[]>([]);
	const live = [pair.from, pair.to].filter((id) => id !== null);
	const aged = [
		...live.filter((id) => !order.includes(id)),
		...order.filter((id) => live.includes(id)),
	];

	const show = (next: Pair) =>
		navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: pairSearch(next),
			replace: true,
			resetScroll: false,
		});
	const written = pairSearch(pair);
	const key = `${written.from}/${written.to}`;
	const resolved =
		!pinned &&
		!networkFailed &&
		items?.some((item) => item.version_id === current) === true;
	const sent = useRef<string | null>(null);
	// Pins a pair the URL did not name, once, so a refreshed list cannot move it.
	useEffect(() => {
		if (pinned) sent.current = null;
		if (!resolved || sent.current === key) return;
		sent.current = key;
		void show(pair);
	});

	const pick = (id: string) => {
		const next = pickVersion(pair, aged[0] ?? null, id);
		const kept = [next.from, next.to];
		setOrder([
			...aged.filter((each) => each !== id && kept.includes(each)),
			...(kept.includes(id) ? [id] : []),
		]);
		void show(next);
	};

	return (
		<HistoryPageFrame>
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
				error={networkFailed}
				onRetry={() => void network.refetch()}
			/>
		</HistoryPageFrame>
	);
}

// From `lg` the page is the viewport below the shell, so the panel scrolls its rows.
function HistoryPageFrame({ children }: { children: ReactNode }) {
	return (
		<div
			style={
				{
					"--history-height": "calc(100svh - var(--shell-height))",
				} as CSSProperties
			}
			className="flex flex-1 flex-col gap-3 p-3 lg:h-(--history-height) lg:flex-none lg:flex-row"
		>
			{children}
		</div>
	);
}

const NO_PICKS: Pair = { from: null, to: null };

export function HistoryPageSkeleton() {
	const { project = "", name = "" } = useParams({ strict: false });
	return (
		<HistoryPageFrame>
			<VersionPanel
				items={undefined}
				error={null}
				onRetry={() => {}}
				current={undefined}
				pair={NO_PICKS}
				onPick={() => {}}
			/>
			<CompareVersions
				project={project}
				name={name}
				items={undefined}
				current={undefined}
				pair={NO_PICKS}
				error={null}
				onRetry={() => {}}
			/>
		</HistoryPageFrame>
	);
}
