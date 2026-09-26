import { createFileRoute } from "@tanstack/react-router";
import { ShellLayout } from "#/features/shell/shell-layout";

export const Route = createFileRoute("/_shell")({
	component: ShellLayout,
});
