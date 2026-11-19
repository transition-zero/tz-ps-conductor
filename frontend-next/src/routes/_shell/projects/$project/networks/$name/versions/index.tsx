import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/",
)({
	validateSearch: (search): { version?: string } =>
		typeof search.version === "string" ? { version: search.version } : {},
	component: () => <Placeholder page="history" />,
});
