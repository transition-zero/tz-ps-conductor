import { createFileRoute } from "@tanstack/react-router";
import { inspectorRoute } from "@/features/inspector/use-inspector";
import { MapPage } from "@/features/map/map-page";
import { networkMapQueryOptions } from "@/features/map/utils";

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
