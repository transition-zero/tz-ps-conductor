import { createFileRoute, notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	frameworkMethodsQueryOptions,
	latestRunQueryOptions,
	recentRunsQueryOptions,
} from "@/features/runs/utils";
import { SolvePage } from "@/features/solve/solve-page";
import { readSolveSearch, runQueryOptions } from "@/features/solve/utils";
import { isApiNotFound } from "@/lib/errors";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/solve",
)({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: readSolveSearch,
	beforeLoad: async ({ context: { queryClient }, params, search }) => {
		if (search.run === undefined) return;
		try {
			const { network } = await queryClient.query({
				...runQueryOptions(search.run),
				staleTime: "static",
			});
			if (network?.project === params.project && network.name === params.name)
				return;
		} catch (error) {
			if (!isApiNotFound(error)) throw error;
		}
		throw notFound();
	},
	// No guard on `cause`: another network's page is a "stay" of this route.
	loader: async ({ context: { queryClient }, params }) => {
		const network = await queryClient.query({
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
