import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";

export const Route = createFileRoute("/_shell/projects/")({
	staticData: { page: "projects" },
	component: Placeholder,
});
