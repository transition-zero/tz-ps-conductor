import { useQuery } from "@tanstack/react-query";
import {
	notFound,
	useNavigate,
	useParams,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { draftKey } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { changeCount } from "@/features/drafts/utils";
import { CompareVersions } from "@/features/history/compare-versions";
import { DRAFT_PICK } from "@/features/history/constants";
import {
	buildHistory,
	draftPickBase,
	type HistorySearch,
	isPinned,
	orderByAge,
	type Pair,
	pairSearch,
	pickVersion,
	pinnedPair,
	resolvePair,
	stepPair,
} from "@/features/history/utils";
import { VersionPanel } from "@/features/history/version-panel";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { useRestoreVersion } from "@/features/networks/use-restore-version";
import type { UsageEvents } from "@/features/product-tips/events";
import { isApiNotFound } from "@/lib/errors";

declare module "@tanstack/react-router" {
	interface HistoryState {
		historyChecked?: boolean;
		canGoBack?: boolean;
		pickOrder?: string[];
		compareFrom?: UsageEvents["versions_compared"]["from"];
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
	const networkFailed = network.isError ? network.error : null;
	const draftBase =
		items === undefined ? null : draftPickBase(record, current, items);
	const pinned = isPinned(search) && checked;
	const pair = pinned
		? pinnedPair(search)
		: resolvePair(search, items ?? [], current, draftBase);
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

	const show = (
		next: Pair,
		pickOrder?: string[],
		compareFrom?: "version_history" | "draft_row",
	) =>
		navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: pairSearch(next),
			replace: true,
			resetScroll: false,
			state: (previous) => ({
				...previous,
				historyChecked: true,
				compareFrom,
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
		void show(
			next,
			[
				...aged.filter((each) => each !== id && kept.includes(each)),
				...(kept.includes(id) ? [id] : []),
			],
			id === DRAFT_PICK ? "draft_row" : "version_history",
		);
	};
	const { rows } = buildHistory(items ?? [], current);
	const steps = [
		...(draftBase === null ? [] : [DRAFT_PICK]),
		...rows
			.map((row) => row.version.version_id)
			.filter((id) => id !== DRAFT_PICK),
	];
	const pick = (id: string) =>
		choose(
			orderByAge(pickVersion(pair, aged[0] ?? null, id, draftBase), steps),
			id,
		);
	// A version the step kept counts as picked before the one it stepped onto.
	const step = (by: -1 | 1) => {
		const next = stepPair(pair, steps, draftBase, by);
		if (next === null) return null;
		const kept = (id: string) => id === pair.from || id === pair.to;
		const moved = [next.from, next.to];
		return () =>
			void show(next, [
				...moved.filter(kept),
				...moved.filter((id) => !kept(id)),
			]);
	};

	// The page is unmounted when a restore settles after the user leaves it, so the
	// pair moves only while this page is open.
	const restored = useRestoreVersion((state) => state.wrote);
	const seenRestore = useRef(restored);
	useEffect(() => {
		const settled = restored !== seenRestore.current;
		seenRestore.current = restored;
		if (
			settled &&
			restored?.origin === "history-row" &&
			restored.project === project &&
			restored.name === name
		)
			void show({ from: restored.restored, to: restored.written }, [
				restored.restored,
				restored.written,
			]);
	});

	// A Save that wrote a version moves Compare from the draft onto it. One that wrote
	// nothing clears it, whatever it left in the draft, as does anything that leaves no
	// draft to pick, once a save in flight has settled. A failed Save keeps it.
	const saveKey = draftKey(project, name);
	const saving = useSaveVersion((state) => state.saving === saveKey);
	const wrote = useSaveVersion((state) => state.wrote[saveKey]);
	const seen = useRef(wrote);
	const leaving = useRef(false);
	useEffect(() => {
		const settled = wrote !== seen.current;
		seen.current = wrote;
		if (pair.to !== DRAFT_PICK) {
			leaving.current = false;
			return;
		}
		if (leaving.current) return;
		const kept = aged.filter((id) => id !== DRAFT_PICK);
		if (settled && wrote?.version != null) {
			leaving.current = true;
			void show({ from: pair.from, to: wrote.version }, [
				...kept,
				wrote.version,
			]);
		} else if (
			(settled && wrote?.kept !== undefined) ||
			(!saving &&
				current !== undefined &&
				items !== undefined &&
				draftBase === null)
		) {
			leaving.current = true;
			void show({ from: pair.from, to: null }, kept);
		} else if (draftBase !== null && pair.from !== draftBase) {
			void show({ from: draftBase, to: DRAFT_PICK }, kept);
		}
	});
	// A draft URL the route could not check is settled once the list and Current read,
	// as the route settles it, so an old URL never picks a draft that comes later:
	// written as its pair, or without its token, unchecked, while Current is unlisted.
	const settling = useRef<string>(undefined);
	useEffect(() => {
		const asked = JSON.stringify(search);
		if (
			pinned ||
			search.to !== DRAFT_PICK ||
			items === undefined ||
			current === undefined ||
			settling.current === asked
		)
			return;
		settling.current = asked;
		if (items.some((item) => item.version_id === current)) {
			void show(pair, aged);
			return;
		}
		const { to: _, ...unpicked } = search;
		void navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: unpicked,
			replace: true,
			resetScroll: false,
		});
	});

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
				project={project}
				name={name}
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
								picked: pair.to === DRAFT_PICK,
								onPick: draftBase === null ? undefined : () => pick(DRAFT_PICK),
								rests:
									record.seriesBaseVersion !== undefined
										? "split"
										: current === undefined
											? "unknown"
											: record.baseVersion === current
												? "current"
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
				newer={step(-1)}
				older={step(1)}
				onClose={close}
				draft={pair.to === DRAFT_PICK ? record : undefined}
				draftPickable={draftBase !== null}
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
				project={project}
				name={name}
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
				newer={null}
				older={null}
			/>
		</HistoryPageFrame>
	);
}
