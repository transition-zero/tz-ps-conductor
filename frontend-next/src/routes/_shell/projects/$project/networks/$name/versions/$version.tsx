import { createFileRoute } from "@tanstack/react-router";
import { loadReadOnlyVersion } from "@/features/shell/load";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version",
)({
	loader: ({ context, params, location }) =>
		loadReadOnlyVersion(context.queryClient, params, location),
});
