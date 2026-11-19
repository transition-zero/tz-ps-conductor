import { createFileRoute } from "@tanstack/react-router";
import { MapPage, mapPageQueryOptions } from "@/features/map/map-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/map",
)({
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: ({ context: { queryClient }, params, cause }) =>
		cause === "enter"
			? Promise.allSettled([
					queryClient.query(
						mapPageQueryOptions(params.project, params.name, params.version),
					),
				])
			: undefined,
	component: VersionMap,
	pendingComponent: VersionMap,
});

function VersionMap() {
	const { project, name, version } = Route.useParams();
	return <MapPage project={project} name={name} version={version} />;
}
