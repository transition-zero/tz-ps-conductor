import { createFileRoute } from "@tanstack/react-router";
import { stepListQueryOptions } from "@/features/workflows/steps";
import {
	WorkflowEditor,
	WorkflowEditorSkeleton,
} from "@/features/workflows/workflow-editor";

export const Route = createFileRoute(
	"/_shell/projects/$project/workflows/$workflow",
)({
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: ({ context: { queryClient } }) =>
		Promise.allSettled([
			queryClient.query({ ...stepListQueryOptions(), staleTime: "static" }),
		]),
	component: WorkflowEditor,
	pendingComponent: WorkflowEditorSkeleton,
});
