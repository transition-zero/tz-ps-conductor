import { getRouteApi } from "@tanstack/react-router";
import {
	createContext,
	type FocusEvent,
	type KeyboardEvent,
	type MouseEvent,
	useContext,
} from "react";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * The node of the canvas's tree that holds its one tab stop, and a way to focus a node
 * once the canvas has drawn it.
 */
export const WorkflowTreeStop = createContext<{
	id: string | undefined;
	move: (id: string) => void;
	focus: (id: string) => void;
}>({ id: undefined, move: () => {}, focus: () => {} });

/**
 * Whether the use `path` is the one `?step` names, the handlers that select it, and its
 * place in the tree's one tab stop.
 */
export function useWorkflowSelection(path: string) {
	const stop = useContext(WorkflowTreeStop);
	const isSelected = routeApi.useSearch({
		select: (search) => search.step === path,
	});
	const navigate = routeApi.useNavigate();
	const select = () =>
		void navigate({
			search: (prev) => ({ ...prev, step: path, function: undefined }),
			replace: true,
		});
	return {
		isSelected,
		tabIndex: stop.id === path ? 0 : -1,
		onFocus: (event: FocusEvent) => {
			if (event.target === event.currentTarget) stop.move(path);
		},
		// A click on a value's control, or inside the popover it opens, edits the value
		// and leaves the selection as it is; so does a click inside a step's output.
		onClick: (event: MouseEvent) => {
			event.stopPropagation();
			const target = event.target;
			if (
				!(target instanceof Element) ||
				!event.currentTarget.contains(target) ||
				(target !== event.currentTarget &&
					target.closest(
						"button, input, textarea, [role=combobox], [data-slot=workflow-step-output]",
					) !== null)
			)
				return;
			select();
		},
		onKeyDown: (event: KeyboardEvent) => {
			if (event.target !== event.currentTarget) return;
			if (event.key !== "Enter" && event.key !== " ") return;
			// ⌘↵ and Ctrl+Enter run the workflow, from the window.
			if (event.metaKey || event.ctrlKey) return;
			event.preventDefault();
			select();
		},
	};
}
