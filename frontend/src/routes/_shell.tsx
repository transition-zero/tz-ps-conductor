import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellLayout } from "#/features/shell/shell-layout";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell")({
	component: ShellLayout,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
});
