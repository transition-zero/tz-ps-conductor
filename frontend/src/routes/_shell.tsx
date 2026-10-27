import { createFileRoute } from "@tanstack/react-router";
import { FIRST_PROJECTS_PAGE } from "#/features/projects/project-pages";
import { ShellError } from "#/features/shell/shell-error";
import { ShellLayout } from "#/features/shell/shell-layout";
import { getGetVersionQueryOptions } from "#/sdk/generated/capabilities/capabilities";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";

export const Route = createFileRoute("/_shell")({
	loader: ({ context }) => {
		void context.queryClient.prefetchQuery(
			getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
		);
		void context.queryClient.prefetchQuery(getGetVersionQueryOptions());
	},
	component: ShellLayout,
	errorComponent: ShellError,
});
