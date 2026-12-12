import { getRouteApi } from "@tanstack/react-router";
import type { KeyboardEvent, MouseEvent } from "react";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** Whether a node is the one `?step` names, and the handlers that select it. */
export function useWorkflowSelection(id: string) {
	const isSelected = routeApi.useSearch({
		select: (search) => search.step === id,
	});
	const navigate = routeApi.useNavigate();
	const select = () =>
		void navigate({
			search: (prev) => ({ ...prev, step: id }),
			replace: true,
		});
	return {
		isSelected,
		onClick: (event: MouseEvent) => {
			event.stopPropagation();
			select();
		},
		onKeyDown: (event: KeyboardEvent) => {
			if (event.target !== event.currentTarget) return;
			if (event.key !== "Enter" && event.key !== " ") return;
			event.preventDefault();
			select();
		},
	};
}
