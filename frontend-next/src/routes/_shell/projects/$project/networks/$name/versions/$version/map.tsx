import { createFileRoute } from "@tanstack/react-router";
import { MapPage } from "@/features/map/map-page";
import { networkMapQueryOptions } from "@/features/map/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/map",
)({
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
	return <MapPage project={project} name={name} version={version} />;
}
