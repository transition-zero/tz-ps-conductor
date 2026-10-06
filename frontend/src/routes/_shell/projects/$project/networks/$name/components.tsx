import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ComponentsLayout } from "#/features/components/components-layout";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components",
)({ component: ComponentsRoute });

function ComponentsRoute() {
	const { project, name } = Route.useParams();
	return (
		<ComponentsLayout project={project} network={name}>
			<Outlet />
		</ComponentsLayout>
	);
}
