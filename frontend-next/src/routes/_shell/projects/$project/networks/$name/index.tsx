import { createFileRoute } from "@tanstack/react-router";
import { NetworkOverview } from "@/features/networks/network-overview";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/",
)({
	component: function Overview() {
		const { project, name } = Route.useParams();
		return <NetworkOverview project={project} name={name} />;
	},
});
