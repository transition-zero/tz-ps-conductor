import { createFileRoute } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { MapPage } from "@/features/map/map-page";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { inspectorRoute } from "@/features/map/selection";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/map",
)({
	...inspectorRoute,
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: async ({ context: { queryClient }, params, cause }) => {
		if (cause !== "enter") return;
		const network = await queryAgainIfCancelled(queryClient, {
			...getGetNetworkQueryOptions(params.project, params.name),
			staleTime: "static",
		});
		await Promise.allSettled([
			queryClient.query(
				networkMapQueryOptions(
					params.project,
					params.name,
					network.version_id ?? undefined,
				),
			),
		]);
	},
	component: CurrentMap,
	pendingComponent: () => null,
	pendingMinMs: 0,
});

function CurrentMap() {
	const { project, name } = Route.useParams();
	const { selected } = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<MapPage
			project={project}
			name={name}
			selected={selected}
			onSelect={(next) =>
				// Restoring scroll on each selection would move the table off the row it just revealed.
				navigate({ search: { selected: next }, resetScroll: false })
			}
		/>
	);
}
