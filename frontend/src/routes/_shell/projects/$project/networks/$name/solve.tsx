import { createFileRoute, notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	frameworkMethodsQueryOptions,
	latestRunQueryOptions,
	networkRunsQueryOptions,
	recentRunsQueryOptions,
	runQueryOptions,
} from "@/features/runs/utils";
import { SolvePage } from "@/features/solve/solve-page";
import { readSolveSearch } from "@/features/solve/utils";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/solve",
)({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: readSolveSearch,
	beforeLoad: async ({ context: { queryClient }, params, search }) => {
		const id = search.run;
		if (id === undefined) return;
		const [named, ofNetwork] = await Promise.allSettled([
			queryClient.query({ ...runQueryOptions(id), staleTime: "static" }),
			queryClient.query(networkRunsQueryOptions(params.project, params.name)),
			// The note compares the run with the latest, which may have started since.
			queryClient.query({
				...recentRunsQueryOptions(params.project, params.name),
				staleTime: 0,
			}),
		]);
		// A run keeps the names it was submitted under, but is listed under its network's
		// current names. Any other failed read leaves the card to say so.
		if (
			(ofNetwork.status === "fulfilled" &&
				!ofNetwork.value.some((run) => run.id === id)) ||
			(named.status === "rejected" && isApiNotFound(named.reason))
		)
			throw notFound();
	},
	// No guard on `cause`: another network's page is a "stay" of this route.
	loader: async ({ context: { queryClient }, params }) => {
		const network = await queryAgainIfCancelled(queryClient, {
			...getGetNetworkQueryOptions(params.project, params.name),
			staleTime: "static",
		});
		await Promise.allSettled([
			queryClient.query(latestRunQueryOptions(params.project, params.name)),
			queryClient.query(recentRunsQueryOptions(params.project, params.name)),
			queryClient.query(frameworkMethodsQueryOptions(network.framework)),
		]);
	},
	component: Solve,
	pendingComponent: SolvePending,
	pendingMinMs: 0,
});

function Solve() {
	const { project, name } = Route.useParams();
	const { run } = Route.useSearch();
	// Another network's page starts afresh: its form, its post and its key.
	return (
		<SolvePage
			key={`${project}/${name}`}
			project={project}
			name={name}
			runId={run}
		/>
	);
}

function SolvePending() {
	const { project, name } = Route.useParams();
	const { run } = Route.useSearch();
	return <SolvePage project={project} name={name} runId={run} pending />;
}
