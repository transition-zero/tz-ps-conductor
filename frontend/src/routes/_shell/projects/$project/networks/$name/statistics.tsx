import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	loadStatisticsPage,
	readStatisticsSearch,
	StatisticsPage,
} from "#/features/statistics/statistics-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/statistics",
)({
	validateSearch: readStatisticsSearch,
	loader: ({ context, params }) =>
		loadStatisticsPage(context.queryClient, params.project, params.name),
	component: StatisticsRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function StatisticsRoute() {
	const { project, name } = Route.useParams();
	const search = Route.useSearch();
	return <StatisticsPage project={project} name={name} search={search} />;
}
