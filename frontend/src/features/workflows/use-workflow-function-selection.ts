import { getRouteApi } from "@tanstack/react-router";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** The function `?function` names; selecting one clears the selected step. */
export function useWorkflowFunctionSelection(): {
	selected: string | undefined;
	select: (name: string) => void;
} {
	const selected = routeApi.useSearch({ select: (search) => search.function });
	const navigate = routeApi.useNavigate();
	return {
		selected,
		select: (name) =>
			void navigate({
				search: (prev) => ({ ...prev, step: undefined, function: name }),
				replace: true,
			}),
	};
}
