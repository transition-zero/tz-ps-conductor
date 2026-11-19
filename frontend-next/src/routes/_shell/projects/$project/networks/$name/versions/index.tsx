import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	HistoryPage,
	HistoryPageSkeleton,
} from "@/features/history/history-page";
import {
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
	beforeLoad: async ({ context, params, search, cause }) => {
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
		// Entering History checks its URL once; a pick on the page writes ids already checked.
		if (cause !== "enter") return;

		const { project, name } = params;
		let pair: Pair;
		try {
			// Fresh reads: a cached Current or list from before a run landed would write an
			// old pair, or drop an id the run added.
			const list = () =>
				queryClient.query({
					...getListNetworkVersionsQueryOptions(project, name),
					staleTime: 0,
				});
			let versions = await list();
			const network = await queryClient.query({
				...getGetNetworkQueryOptions(project, name),
				staleTime: 0,
			});
			const holdsCurrent = () =>
				versions.items.some((item) => item.version_id === network.version_id);
			// A run that landed between the two reads leaves Current out of the list.
			if (!holdsCurrent()) versions = await list();
			if (!holdsCurrent()) return;
			pair = resolvePair(search, versions.items, network.version_id);
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();
			return;
		}
		const written = pairSearch(pair);
		if (
			search.from === written.from &&
			search.to === written.to &&
			search.version === undefined
		)
			return;
		throw redirect({
			to: "/projects/$project/networks/$name/versions",
			params,
			search: written,
			replace: true,
		});
	},
	pendingComponent: HistoryPageSkeleton,
	component: function History() {
		const { project, name } = Route.useParams();
		return (
			<HistoryPage project={project} name={name} search={Route.useSearch()} />
		);
	},
});
