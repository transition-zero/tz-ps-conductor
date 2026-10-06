import { createFileRoute, Outlet } from "@tanstack/react-router";
import { DraftBar } from "#/features/components/draft-bar";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components",
)({ component: ComponentsLayout });

function ComponentsLayout() {
	const { project, name } = Route.useParams();
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<DraftBar project={project} network={name} />
			<Outlet />
		</div>
	);
}
