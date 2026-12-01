import { createFileRoute } from "@tanstack/react-router";
import { VisualisationTab } from "@/features/visualisation/visualisation-tab";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/visualisation",
)({
	component: function Visualisation() {
		const { project, name } = Route.useParams();
		return <VisualisationTab project={project} name={name} />;
	},
});
