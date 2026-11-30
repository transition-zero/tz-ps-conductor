import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { loadDraft, readDraftRecord } from "@/features/drafts/store";
import { compareVersionsQueryOptions } from "@/features/history/compare-versions";
import { DRAFT_PICK } from "@/features/history/constants";
import {
	HistoryPage,
	HistoryPageSkeleton,
} from "@/features/history/history-page";
import {
	draftPickBase,
	type Pair,
	pairSearch,
	readHistorySearch,
	resolvePair,
} from "@/features/history/utils";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { isApiNotFound } from "@/lib/errors";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/",
)({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: readHistorySearch,
	beforeLoad: async ({
		context,
		params,
		search,
		cause,
		location,
	}): Promise<{ checked: boolean }> => {
		const { queryClient } = context;
		let capabilities: Capabilities | undefined;
		try {
			capabilities = await queryClient.query({
				...getGetCapabilitiesQueryOptions(),
				staleTime: "static",
			});
		} catch {
			capabilities = undefined;
		}
		if (!keepsNetworkHistory(capabilities)) {
			throw redirect({
				to: "/projects/$project/networks/$name",
				params,
				replace: true,
			});
		}
		if (cause === "preload") return { checked: false };
		// The router reuses this match across networks and calls that "stay" too, so only
		// the page's own writes, which hold ids it read, skip the check.
		if (cause === "stay" && location.state.historyChecked) {
			return { checked: true };
		}

		const { project, name } = params;
		let pair: Pair | null = null;
		try {
			// Fresh reads: a cached Current or list from before a run landed would write an
			// old pair, or drop an id the run added. No retries: a failing read would hold the
			// whole page blank, and the page's own reads retry behind its loading state.
			const list = () =>
				queryClient.query({
					...getListNetworkVersionsQueryOptions(project, name),
					staleTime: 0,
					retry: false,
				});
			let [versions, network] = await Promise.all([
				list(),
				queryClient.query({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
					retry: false,
				}),
			]);
			const holdsCurrent = () =>
				versions.items.some((item) => item.version_id === network.version_id);
			// A run that landed between the two reads leaves Current out of the list.
			if (!holdsCurrent()) versions = await list();
			if (holdsCurrent()) {
				if (search.to === DRAFT_PICK) await loadDraft(project, name);
				pair = resolvePair(
					search,
					versions.items,
					network.version_id,
					draftPickBase(
						readDraftRecord(project, name),
						network.version_id,
						versions.items,
					),
				);
			}
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();
			return { checked: false };
		}
		if (pair === null) {
			if (search.to !== DRAFT_PICK) return { checked: false };
			// The draft can be picked only beside a listed Current; without one its token
			// is dropped, as an unknown id is, and the pair is left for the page.
			const { to: _, ...unpicked } = search;
			throw redirect({
				to: "/projects/$project/networks/$name/versions",
				params,
				search: unpicked,
				replace: true,
			});
		}
		const written = pairSearch(pair);
		if (
			search.from === written.from &&
			search.to === written.to &&
			search.version === undefined
		)
			return { checked: true };
		throw redirect({
			to: "/projects/$project/networks/$name/versions",
			params,
			search: written,
			replace: true,
			state: (previous) => ({ ...previous, historyChecked: true }),
		});
	},
	loaderDeps: ({ search: { from, to } }) => ({ from, to }),
	// Not awaited: the version panel draws without waiting for the compare. Only a pair
	// `beforeLoad` checked against the list is read; the page resolves any other. The
	// draft is compared in the page.
	loader: ({
		context: { queryClient, checked },
		params,
		deps: { from, to },
	}) => {
		if (
			checked &&
			from &&
			to &&
			from !== to &&
			![from, to].includes(DRAFT_PICK)
		) {
			void queryClient.prefetchQuery(
				compareVersionsQueryOptions(params.project, params.name, from, to),
			);
		}
	},
	pendingComponent: HistoryPageSkeleton,
	component: function History() {
		const { project, name } = Route.useParams();
		return (
			<HistoryPage
				key={`${project}/${name}`}
				project={project}
				name={name}
				search={Route.useSearch()}
				checked={Route.useRouteContext({ select: ({ checked }) => checked })}
			/>
		);
	},
});
