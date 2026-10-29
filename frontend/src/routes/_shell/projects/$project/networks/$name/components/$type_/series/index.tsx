import { createFileRoute } from "@tanstack/react-router";
import {
	AttributeSeriesPage,
	loadSeriesSetPage,
} from "#/features/series/attribute-series-page";
import {
	readSeriesSetSearch,
	type SeriesSetSearch,
} from "#/features/series/series-set";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type_/series/",
)({
	validateSearch: (search): SeriesSetSearch => readSeriesSetSearch(search),
	loaderDeps: ({ search }) => ({
		attribute: search.attribute,
		version: search.version,
	}),
	loader: ({ context, params, deps }) =>
		loadSeriesSetPage(
			context.queryClient,
			params.project,
			params.name,
			params.type,
			deps,
		),
	component: SeriesSetRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function SeriesSetRoute() {
	const { project, name, type } = Route.useParams();
	const search = Route.useSearch();
	return (
		<AttributeSeriesPage
			project={project}
			network={name}
			type={type}
			search={search}
		/>
	);
}
