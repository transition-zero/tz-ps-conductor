import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	loadWorkflowVersionsPage,
	WorkflowVersionsPage,
} from "#/features/workflows/workflow-versions-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/workflows/$name/versions",
)({
	loader: ({ context, params }) =>
		loadWorkflowVersionsPage(context.queryClient, params.project, params.name),
	component: WorkflowVersionsRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function WorkflowVersionsRoute() {
	const { project, name } = Route.useParams();
	return <WorkflowVersionsPage project={project} name={name} />;
}
