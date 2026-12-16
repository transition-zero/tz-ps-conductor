import {
	createFileRoute,
	redirect,
	useParams,
	useSearch,
} from "@tanstack/react-router";
import { useMemo } from "react";
import {
	cardSearch,
	loadDashboards,
	pageSearch,
	savedLink,
	sayGone,
} from "@/features/visualisation/dashboards";
import { VisualisationTab } from "@/features/visualisation/visualisation-tab";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
)({
	validateSearch: pageSearch,
	beforeLoad: async ({ context, params, preload, location }) => {
		const dashboards = await loadDashboards(
			context.queryClient,
			params.project,
			params.name,
		);
		const [first] = dashboards;
		if (!first || dashboards.some(({ id }) => id === params.dashboard)) return;
		const saved = dashboards.find(({ layout }) => layout === params.dashboard);
		if (saved)
			throw redirect({
				href: savedLink(location.href, params.dashboard, saved.id),
				replace: true,
			});
		if (!preload) sayGone();
		throw redirect({
			to: "/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
			params: { ...params, dashboard: first.id },
			search: true,
			replace: true,
		});
	},
	component: function Dashboard() {
		const { project, name, version, dashboard } = Route.useParams();
		// The editor's route, under this one, draws nothing of its own.
		const { card } = useParams({ strict: false });
		const search = useSearch({ strict: false });
		// The router shares an unchanged search, so the cards' page filter changes only with it.
		const page = useMemo(() => pageSearch(search), [search]);
		return (
			<VisualisationTab
				project={project}
				name={name}
				version={version}
				dashboard={dashboard}
				editing={
					card === undefined ? undefined : { card, ...cardSearch(search) }
				}
				page={page}
			/>
		);
	},
});
