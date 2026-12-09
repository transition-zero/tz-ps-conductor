import { createFileRoute } from "@tanstack/react-router";
import {
	storedWorkflowsQueryOptions,
	WorkflowsPage,
} from "@/features/workflows/workflows-page";

export const Route = createFileRoute("/_shell/projects/$project/workflows/")({
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: ({ context: { queryClient }, params }) =>
		Promise.allSettled([
			queryClient.query({
				...storedWorkflowsQueryOptions(params.project),
				staleTime: "static",
			}),
		]),
	component: WorkflowsPage,
	pendingComponent: WorkflowsPage,
});
