import { getRouteApi } from "@tanstack/react-router";
import { listOwners } from "@/features/workflows/form";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import { scrollToNode } from "@/features/workflows/utils";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Selects a node, unfolds the frames around it and scrolls to it, though it is selected
 * already.
 */
export function useWorkflowReveal(): (id: string) => void {
	const navigate = routeApi.useNavigate();
	const { project, workflow } = routeApi.useParams();
	const { form } = useWorkflowEditing();
	return (id) => {
		if (form !== null)
			useWorkflowFolds
				.getState()
				.setFolded(project, workflow, listOwners(form, id), false);
		void navigate({
			search: (prev) => ({ ...prev, step: id }),
			replace: true,
		}).then(() => scrollToNode(id));
	};
}
