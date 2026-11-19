import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute(
	"/_shell/projects/$project/workflows/$name",
)({ component: Outlet });
