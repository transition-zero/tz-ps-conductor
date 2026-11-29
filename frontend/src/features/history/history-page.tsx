import { useQuery } from "@tanstack/react-query";
import {
	notFound,
	useNavigate,
	useParams,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type CSSProperties, type ReactNode, useEffect } from "react";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { changeCount } from "@/features/drafts/utils";
import { CompareVersions } from "@/features/history/compare-versions";
import {
	buildHistory,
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

declare module "@tanstack/react-router" {
	interface HistoryState {
		historyChecked?: boolean;
		canGoBack?: boolean;
		pickOrder?: string[];
	}
}

// `checked`: the route has checked this URL's picks against the network's versions.
export function HistoryPage({
	project,
	name,
	search,
	checked,
}: {
	project: string;
	name: string;
	search: HistorySearch;
	checked: boolean;
}) {
	const navigate = useNavigate();
	const router = useRouter();
	const versions = useNetworkVersions(project, name);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	if (isApiNotFound(network.error)) throw notFound();
	const items = versions.data?.items;
	const current = network.data?.version_id ?? undefined;
	const record = useDraftRecord(project, name);
	const stale = useStaleDraft(project, name);
	const networkFailed = network.isError ? network.error : null;
	const pinned = isPinned(search) && checked;
	const pair = pinned
		? pinnedPair(search)
		: resolvePair(search, items ?? [], current);
	// Oldest first, kept in this history entry's state so a way in starts afresh. A pick
	// the URL brought counts as older than any made here, Base first.
	const order = useRouterState({
		select: ({ location }) => location.state.pickOrder ?? [],
	});
	const live = [pair.from, pair.to].filter((id) => id !== null);
	const aged = [
		...live.filter((id) => !order.includes(id)),
		...order.filter((id) => live.includes(id)),
	];

	const show = (next: Pair, pickOrder?: string[]) =>
		navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: pairSearch(next),
			replace: true,
			resetScroll: false,
			state: (previous) => ({
				...previous,
				historyChecked: true,
				...(pickOrder === undefined ? {} : { pickOrder }),
			}),
		});
	// The route checks and pins a pair it could not read on arrival.
	const retry = (refetch: () => Promise<unknown>) => {
		void refetch();
		if (!checked) void router.invalidate();
	};

	const choose = (next: Pair, id: string) => {
		const kept = [next.from, next.to];
		void show(next, [
			...aged.filter((each) => each !== id && kept.includes(each)),
			...(kept.includes(id) ? [id] : []),
		]);
	};
	const pick = (id: string) =>
		choose(pickVersion(pair, aged[0] ?? null, id), id);
	const swap = () => {
		void show({ from: pair.to, to: pair.from }, aged);
	};
	const { rows } = buildHistory(items ?? [], current);
	const steps = rows
		.map((row) => row.version.version_id)
		.filter((id) => id !== pair.from);
	const at = steps.indexOf(pair.to ?? "");
	const stepTo = (id: string | undefined) =>
		at === -1 || id === undefined
			? null
			: () => choose({ from: pair.from, to: id }, id);

	const canGoBack = useRouterState({
		select: ({ location }) => location.state.canGoBack === true,
	});
	const close = canGoBack ? () => router.history.back() : undefined;
	useEffect(() => {
		if (close === undefined) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented) close();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	return (
		<HistoryPageFrame>
			<VersionPanel
				items={items}
				error={versions.error}
				onRetry={() => retry(versions.refetch)}
				current={current}
				pair={pair}
				onPick={pick}
				draft={
					record === undefined || changeCount(record) === 0
						? undefined
						: {
								project,
								name,
								record,
								rests:
									stale === undefined
										? "current"
										: record.baseVersion === stale.target
											? "split"
											: "earlier",
							}
				}
			/>
			<CompareVersions
				project={project}
				name={name}
				items={items}
				current={current}
				pair={pair}
				error={networkFailed}
				onRetry={() => retry(network.refetch)}
				onPickAgain={() => {
					void show(NO_PICKS, []);
					void versions.refetch();
				}}
				listFailed={versions.isError}
				onSwap={swap}
				newer={stepTo(steps[at - 1])}
				older={stepTo(steps[at + 1])}
				onClose={close}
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
				onPickAgain={() => {}}
				listFailed={false}
				onSwap={() => {}}
				newer={null}
				older={null}
			/>
		</HistoryPageFrame>
	);
}
