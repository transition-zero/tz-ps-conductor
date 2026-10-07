import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	ComparePlaceholder,
	type CompareSearch,
	readCompareSearch,
} from "#/features/versions/compare-placeholder";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/compare",
)({
	validateSearch: (search): CompareSearch => readCompareSearch(search),
	component: CompareRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function CompareRoute() {
	const search = Route.useSearch();
	return <ComparePlaceholder {...search} />;
}
