import { createFileRoute } from "@tanstack/react-router";
import {
	loadProjectsHome,
	ProjectsHome,
} from "#/features/projects/projects-home";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/projects/")({
	loader: ({ context }) => loadProjectsHome(context.queryClient),
	component: ProjectsHome,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});
