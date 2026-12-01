import { createFileRoute } from "@tanstack/react-router";
import { MapPage } from "@/features/map/map-page";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { inspectorRoute } from "@/features/map/selection";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/map",
)({
	...inspectorRoute,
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
	pendingComponent: () => null,
	pendingMinMs: 0,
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
			onSelect={(next) =>
				// Restoring scroll on each selection would move the table off the row it just revealed.
				navigate({ search: { selected: next }, resetScroll: false })
			}
		/>
	);
}
