import { getRouteApi } from "@tanstack/react-router";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	unfoldPath,
	useFoldScope,
} from "@/features/workflows/use-workflow-folds";
import { scrollToNode } from "@/features/workflows/utils";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Selects a use, unfolds the frames and opens the calls around it and scrolls to it,
 * though it is selected already.
 */
export function useWorkflowReveal(): (path: string) => void {
	const navigate = routeApi.useNavigate();
	const scope = useFoldScope();
	const { form } = useWorkflowEditing();
	return (path) => {
		if (form !== null) unfoldPath(scope, form, path);
		void navigate({
			search: (prev) => ({ ...prev, step: path, function: undefined }),
			replace: true,
		}).then(() => scrollToNode(path));
	};
}
