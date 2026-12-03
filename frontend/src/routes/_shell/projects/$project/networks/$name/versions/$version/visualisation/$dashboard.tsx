import {
	createFileRoute,
	redirect,
	useParams,
	useSearch,
} from "@tanstack/react-router";
import {
	cardSearch,
	loadDashboards,
	sayGone,
} from "@/features/visualisation/dashboards";
import { VisualisationTab } from "@/features/visualisation/visualisation-tab";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
)({
	beforeLoad: async ({ context, params, preload }) => {
		const dashboards = await loadDashboards(
			context.queryClient,
			params.project,
			params.name,
		);
		const [first] = dashboards;
		if (!first || dashboards.some(({ id }) => id === params.dashboard)) return;
		if (!preload) sayGone();
		throw redirect({
			to: "/projects/$project/networks/$name/versions/$version/visualisation/$dashboard",
			params: { ...params, dashboard: first.id },
			replace: true,
		});
	},
	component: function Dashboard() {
		const { project, name, version, dashboard } = Route.useParams();
		// The editor's route, under this one, draws nothing of its own.
		const { card } = useParams({ strict: false });
		const search = cardSearch(useSearch({ strict: false }));
		return (
			<VisualisationTab
				project={project}
				name={name}
				version={version}
				dashboard={dashboard}
				editing={card === undefined ? undefined : { card, ...search }}
			/>
		);
	},
});
