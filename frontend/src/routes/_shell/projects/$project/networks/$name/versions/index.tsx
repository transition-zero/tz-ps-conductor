import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	loadVersionsPage,
	VersionsPage,
} from "#/features/versions/versions-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/",
)({
	loader: ({ context, params }) =>
		loadVersionsPage(context.queryClient, params.project, params.name),
	component: VersionsRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function VersionsRoute() {
	const { project, name } = Route.useParams();
	return <VersionsPage project={project} name={name} />;
}
