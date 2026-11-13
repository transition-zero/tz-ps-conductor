import { createFileRoute } from "@tanstack/react-router";
import {
	ComponentTypePage,
	type ComponentTypeSearch,
	loadComponentTypePage,
	readComponentTypeSearch,
} from "#/features/components/component-type-page";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type",
)({
	validateSearch: (search): ComponentTypeSearch =>
		readComponentTypeSearch(search),
	loaderDeps: ({ search }) => ({ version: search.version }),
	loader: ({ context, params, deps }) =>
		loadComponentTypePage(
			context.queryClient,
			params.project,
			params.name,
			params.type,
			deps,
		),
	component: ComponentTypeGridRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ComponentTypeGridRoute() {
	const { project, name, type } = Route.useParams();
	const search = Route.useSearch();
	return (
		<ComponentTypePage
			project={project}
			network={name}
			type={type}
			search={search}
		/>
	);
}
