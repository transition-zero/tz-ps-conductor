import { createFileRoute } from "@tanstack/react-router";
import {
	FrameworkPage,
	loadFrameworkPage,
} from "#/features/frameworks/framework-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/frameworks/$framework/")({
	loader: ({ context, params }) =>
		loadFrameworkPage(context.queryClient, params.framework),
	component: FrameworkRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function FrameworkRoute() {
	const { framework } = Route.useParams();
	return <FrameworkPage framework={framework} />;
}
