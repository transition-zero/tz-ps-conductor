import { createFileRoute } from "@tanstack/react-router";
import {
	loadSeriesGridPage,
	readSeriesGridSearch,
	SeriesGridPage,
	type SeriesGridSearch,
} from "#/features/series/series-grid-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type_/series/$attribute",
)({
	validateSearch: (search): SeriesGridSearch => readSeriesGridSearch(search),
	loaderDeps: ({ search }) => ({ version: search.version }),
	loader: ({ context, params, deps }) =>
		loadSeriesGridPage(
			context.queryClient,
			params.project,
			params.name,
			params.type,
			params.attribute,
			deps.version,
		),
	component: SeriesGridRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function SeriesGridRoute() {
	const { project, name, type, attribute } = Route.useParams();
	const { version } = Route.useSearch();
	return (
		<SeriesGridPage
			project={project}
			network={name}
			type={type}
			attribute={attribute}
			version={version}
		/>
	);
}
