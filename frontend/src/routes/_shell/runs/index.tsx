import { createFileRoute } from "@tanstack/react-router";
import { loadRunsPage, RunsPage } from "#/features/runs/runs-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/runs/")({
	loader: ({ context }) => loadRunsPage(context.queryClient),
	component: RunsPage,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});
