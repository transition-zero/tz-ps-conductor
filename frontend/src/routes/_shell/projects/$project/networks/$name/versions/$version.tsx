import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	loadVersionPage,
	readVersionPageSearch,
	redirectTypeQuery,
	VersionPage,
	type VersionPageSearch,
} from "#/features/versions/version-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version",
)({
	validateSearch: (search): VersionPageSearch => readVersionPageSearch(search),
	beforeLoad: ({ params, search }) => redirectTypeQuery(params, search),
	loader: ({ context, params }) =>
		loadVersionPage(
			context.queryClient,
			params.project,
			params.name,
			params.version,
		),
	component: VersionRoute,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function VersionRoute() {
	const { project, name, version } = Route.useParams();
	return <VersionPage project={project} name={name} versionId={version} />;
}
