import { createFileRoute, notFound } from "@tanstack/react-router";
import { NetworkOverview } from "@/features/networks/network-overview";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/",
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
	component: function VersionOverview() {
		const { project, name, version } = Route.useParams();
		return <NetworkOverview project={project} name={name} version={version} />;
	},
});
