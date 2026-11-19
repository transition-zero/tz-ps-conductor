import { createFileRoute } from "@tanstack/react-router";
import { getGetVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListProjectsSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { FIRST_PROJECTS_PAGE } from "#/features/projects/project-pages";
import { ShellError } from "#/features/shell/shell-error";
import { ShellLayout } from "#/features/shell/shell-layout";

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
