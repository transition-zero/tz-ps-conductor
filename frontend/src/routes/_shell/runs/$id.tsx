import { createFileRoute } from "@tanstack/react-router";
import {
	loadRunPage,
	RunPage,
	type RunPageSearch,
	readRunPageSearch,
	redirectRemovedTab,
} from "#/features/runs/run-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/runs/$id")({
	validateSearch: (search): RunPageSearch => readRunPageSearch(search),
	beforeLoad: ({ context, params, search }) =>
		redirectRemovedTab(context.queryClient, params.id, search),
	loader: ({ context, params }) => loadRunPage(context.queryClient, params.id),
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
