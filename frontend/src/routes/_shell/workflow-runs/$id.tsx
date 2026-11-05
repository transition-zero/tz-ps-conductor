import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	loadWorkflowRunPage,
	WorkflowRunPage,
} from "#/features/workflow-runs/workflow-run-page";

export const Route = createFileRoute("/_shell/workflow-runs/$id")({
	loader: ({ context, params }) =>
		loadWorkflowRunPage(context.queryClient, params.id),
	component: WorkflowRunRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function WorkflowRunRoute() {
	const { id } = Route.useParams();
	const load = Route.useLoaderData();
	return <WorkflowRunPage id={id} load={load} />;
}
