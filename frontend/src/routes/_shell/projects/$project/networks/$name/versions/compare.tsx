import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	ComparePage,
	type CompareSearch,
	loadComparePage,
	readCompareSearch,
} from "#/features/versions/compare-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/compare",
)({
	validateSearch: (search): CompareSearch => readCompareSearch(search),
	loaderDeps: ({ search }) => search,
	loader: ({ context, params, deps }) =>
		loadComparePage(context.queryClient, params.project, params.name, deps),
	component: CompareRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function CompareRoute() {
	const { project, name } = Route.useParams();
	const search = Route.useSearch();
	const load = Route.useLoaderData();
	return (
		<ComparePage project={project} name={name} search={search} load={load} />
	);
}
