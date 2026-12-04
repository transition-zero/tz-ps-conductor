import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadDashboards } from "@/features/visualisation/dashboards";
import { VisualisationTab } from "@/features/visualisation/visualisation-tab";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/visualisation/",
)({
	beforeLoad: async ({ context, params }) => {
		const [first] = await loadDashboards(
			context.queryClient,
			params.project,
			params.name,
		);
		if (first)
			throw redirect({
				to: "/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
				params: { ...params, dashboard: first.id },
				replace: true,
			});
	},
	// Drawn only where the dashboards could not be read, which the tab says.
	component: function Visualisation() {
		const { project, name, version } = Route.useParams();
		return <VisualisationTab project={project} name={name} version={version} />;
	},
});
