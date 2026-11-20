import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";
import { readComponentTypeSearch } from "@/features/shell/tab-links";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/components/$type",
)({
	validateSearch: readComponentTypeSearch,
	component: () => <Placeholder page="components" />,
});
