import { createFileRoute } from "@tanstack/react-router";
import {
	ProjectsPage,
	projectsQueryOptions,
} from "@/features/projects/projects-page";
import { validateProjectsSearch } from "@/features/projects/utils";

export const Route = createFileRoute("/_shell/projects/")({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: validateProjectsSearch,
	loaderDeps: ({ search }) => search,
	loader: ({ context: { queryClient }, deps, cause }) =>
		cause === "enter"
			? Promise.allSettled([
					queryClient.query({
						...projectsQueryOptions(deps),
						staleTime: "static",
					}),
				])
			: undefined,
	component: ProjectsPage,
	pendingComponent: ProjectsPage,
});
