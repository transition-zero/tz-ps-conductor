import { createFileRoute } from "@tanstack/react-router";
import { loadProjectPage, ProjectPage } from "#/features/projects/project-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/projects/$project/")({
	loader: ({ context, params }) =>
		loadProjectPage(context.queryClient, params.project),
	component: ProjectRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ProjectRoute() {
	const { project } = Route.useParams();
	return <ProjectPage project={project} />;
}
