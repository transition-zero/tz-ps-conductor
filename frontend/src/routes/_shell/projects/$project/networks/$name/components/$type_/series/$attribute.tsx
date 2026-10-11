import { createFileRoute } from "@tanstack/react-router";
import {
	loadSeriesGridPage,
	SeriesGridPage,
} from "#/features/series/series-grid-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type_/series/$attribute",
)({
	loader: ({ context, params }) =>
		loadSeriesGridPage(
			context.queryClient,
			params.project,
			params.name,
			params.type,
			params.attribute,
		),
	component: SeriesGridRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function SeriesGridRoute() {
	const { project, name, type, attribute } = Route.useParams();
	return (
		<SeriesGridPage
			project={project}
			network={name}
			type={type}
			attribute={attribute}
		/>
	);
}
