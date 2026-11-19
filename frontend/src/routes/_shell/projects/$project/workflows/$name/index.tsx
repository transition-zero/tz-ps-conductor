import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { notFoundFrom, ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import { loadStoredWorkflow } from "#/features/workflows/stored-workflow";
import { loadVariableTypes } from "#/features/workflows/variable-types";
import { WorkflowEditorPage } from "#/features/workflows/workflow-editor-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/workflows/$name/",
)({
	loader: async ({ context, params }) => {
		await loadVariableTypes(context.queryClient);
		try {
			await loadStoredWorkflow(
				context.queryClient,
				params.project,
				params.name,
			);
		} catch (error) {
			throw notFoundFrom(error, {
				project: params.project,
				workflow: params.name,
			});
		}
	},
	component: StoredWorkflowRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function StoredWorkflowRoute() {
	const { project, name } = Route.useParams();
	return (
		<WorkflowEditorPage
			key={`${project}/${name}`}
			project={project}
			name={name}
		/>
	);
}
