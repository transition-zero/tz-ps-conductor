import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/solve",
)({
	staticData: { page: "solve" },
	component: Placeholder,
});
