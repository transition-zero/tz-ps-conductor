import { createFileRoute } from "@tanstack/react-router";
import {
	loadRunPage,
	RunPage,
	type RunPageSearch,
	readRunPageSearch,
} from "#/features/runs/run-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/runs/$id")({
	validateSearch: (search): RunPageSearch => readRunPageSearch(search),
	loaderDeps: ({ search }) => ({ tab: search.tab, type: search.type }),
	loader: ({ context, params, deps }) =>
		loadRunPage(context.queryClient, params.id, deps),
	component: RunRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function RunRoute() {
	const { id } = Route.useParams();
	const search = Route.useSearch();
	return <RunPage id={id} search={search} />;
}
