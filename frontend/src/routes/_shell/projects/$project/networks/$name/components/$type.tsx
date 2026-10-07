import { createFileRoute } from "@tanstack/react-router";
import {
	ComponentTypeGridPage,
	loadComponentTypeGridPage,
} from "#/features/components/component-type-grid-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type",
)({
	loader: ({ context, params }) =>
		loadComponentTypeGridPage(
			context.queryClient,
			params.project,
			params.name,
			params.type,
		),
	component: ComponentTypeGridRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ComponentTypeGridRoute() {
	const { project, name, type } = Route.useParams();
	return <ComponentTypeGridPage project={project} network={name} type={type} />;
}
