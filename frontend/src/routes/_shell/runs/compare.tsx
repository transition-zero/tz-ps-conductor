import { createFileRoute } from "@tanstack/react-router";
import {
	loadRunComparisonPage,
	RunComparisonPage,
	type RunComparisonSearch,
	readRunComparisonSearch,
} from "#/features/runs/run-comparison";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute("/_shell/runs/compare")({
	validateSearch: (search): RunComparisonSearch =>
		readRunComparisonSearch(search),
	loaderDeps: ({ search }) => search,
	loader: ({ context, deps }) =>
		loadRunComparisonPage(context.queryClient, deps),
	component: RunComparisonRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function RunComparisonRoute() {
	const search = Route.useSearch();
	return <RunComparisonPage search={search} />;
}
