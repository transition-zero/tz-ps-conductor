import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import { loadVariableTypes } from "#/features/workflows/variable-types";
import { WorkflowEditorPage } from "#/features/workflows/workflow-editor-page";

export const Route = createFileRoute("/_shell/projects/$project/workflows/new")(
	{
		loader: async ({ context }) => {
			await loadVariableTypes(context.queryClient);
		},
		component: NewWorkflowRoute,
		pendingComponent: ShellPending,
		errorComponent: ShellError,
		notFoundComponent: ShellNotFound,
	},
);

function NewWorkflowRoute() {
	const { project } = Route.useParams();
	return <WorkflowEditorPage project={project} />;
}
