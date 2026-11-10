import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/components/$type",
)({
	staticData: { page: "components" },
	component: Placeholder,
});
