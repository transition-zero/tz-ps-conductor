import { createFileRoute } from "@tanstack/react-router";
import { FIRST_PROJECTS_PAGE } from "#/features/projects/project-pages";
import { ProjectsHome } from "#/features/projects/projects-home";
import { reservedNetworksQueryOptions } from "#/features/projects/reserved-project";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";

export const Route = createFileRoute("/_shell/projects/")({
	loader: ({ context }) => {
		void context.queryClient.prefetchQuery(reservedNetworksQueryOptions());
		return context.queryClient.ensureQueryData(
			getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
		);
	},
	component: ProjectsHome,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});
