import { createFileRoute } from "@tanstack/react-router";
import {
	ComponentTypePage,
	loadComponentTypePage,
} from "#/features/frameworks/component-type-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/frameworks/$framework/component-types/$type",
)({
	loader: ({ context, params }) =>
		loadComponentTypePage(context.queryClient, params.framework, params.type),
	component: ComponentTypeRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ComponentTypeRoute() {
	const { framework, type } = Route.useParams();
	return <ComponentTypePage framework={framework} type={type} />;
}
