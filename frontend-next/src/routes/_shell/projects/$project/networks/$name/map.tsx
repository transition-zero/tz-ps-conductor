import { createFileRoute } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useInspector } from "@/features/inspector/use-inspector";
import { MapPage } from "@/features/map/map-page";
import { useMapTable } from "@/features/map/use-map-table";
import {
	followSelection,
	networkMapQueryOptions,
	parseSelected,
	revealSelection,
	validateMapSearch,
} from "@/features/map/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/map",
)({
	validateSearch: validateMapSearch,
	onEnter: ({ search }) => {
		const reveal = parseSelected(search.selected);
		useMapTable.setState({ type: reveal?.type ?? "buses", reveal });
	},
	onStay: ({ params, search }) => {
		followSelection(params, search.selected);
		revealSelection(search.selected);
	},
	onLeave: () => useInspector.getState().close(),
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: async ({ context: { queryClient }, params, cause }) => {
		if (cause !== "enter") return;
		const network = await queryClient.query({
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
	pendingComponent: CurrentMap,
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
			onSelect={(next) => navigate({ search: { selected: next } })}
		/>
	);
}
