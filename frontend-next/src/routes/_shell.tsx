import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ShellFrame } from "@/features/shell/shell-frame";
import { ShellNotFound } from "@/features/shell/shell-not-found";

// The router draws a not-found in place of this route's component, so it draws the
// frame again around it.
export const Route = createFileRoute("/_shell")({
	component: () => (
		<ShellFrame>
			<Outlet />
		</ShellFrame>
	),
	notFoundComponent: () => (
		<ShellFrame>
			<ShellNotFound />
		</ShellFrame>
	),
});
