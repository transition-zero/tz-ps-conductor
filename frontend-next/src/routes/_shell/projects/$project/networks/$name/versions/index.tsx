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
	beforeLoad: async ({ context, params, search }) => {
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
		if (search.from !== undefined || search.to !== undefined) return;

		const { project, name } = params;
		let pair: Pair;
		try {
			// Fresh reads: a cached Current from before a run landed would write an old pair.
			const network = await queryClient.query({
				...getGetNetworkQueryOptions(project, name),
				staleTime: 0,
			});
			const list = () =>
				queryClient.query({
					...getListNetworkVersionsQueryOptions(project, name),
					staleTime: 0,
				});
			let versions = await list();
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
		throw redirect({
			to: "/projects/$project/networks/$name/versions",
			params,
			search: pairSearch(pair),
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
