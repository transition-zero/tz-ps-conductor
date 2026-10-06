import { createFileRoute } from "@tanstack/react-router";
import { loadNetworkPage, NetworkPage } from "#/features/networks/network-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/",
)({
	loader: ({ context, params }) =>
		loadNetworkPage(context.queryClient, params.project, params.name),
	component: NetworkRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function NetworkRoute() {
	const { project, name } = Route.useParams();
	return <NetworkPage project={project} name={name} />;
}
