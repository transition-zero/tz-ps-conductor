import { createFileRoute, notFound } from "@tanstack/react-router";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { VisualisationTab } from "@/features/visualisation/visualisation-tab";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/visualisation",
)({
	beforeLoad: async ({ context, params }) => {
		try {
			await queryAgainIfCancelled(context.queryClient, {
				...networkOverviewQueryOptions(
					params.project,
					params.name,
					params.version,
				),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}
	},
	component: function VersionVisualisation() {
		const { project, name, version } = Route.useParams();
		return <VisualisationTab project={project} name={name} version={version} />;
	},
});
