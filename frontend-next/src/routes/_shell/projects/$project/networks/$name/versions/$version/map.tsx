import { createFileRoute } from "@tanstack/react-router";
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
	"/_shell/projects/$project/networks/$name/versions/$version/map",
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
	loader: ({ context: { queryClient }, params, cause }) =>
		cause === "enter"
			? Promise.allSettled([
					queryClient.query(
						networkMapQueryOptions(params.project, params.name, params.version),
					),
				])
			: undefined,
	component: VersionMap,
	pendingComponent: VersionMap,
});

function VersionMap() {
	const { project, name, version } = Route.useParams();
	const { selected } = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<MapPage
			project={project}
			name={name}
			version={version}
			selected={selected}
			onSelect={(next) => navigate({ search: { selected: next } })}
		/>
	);
}
