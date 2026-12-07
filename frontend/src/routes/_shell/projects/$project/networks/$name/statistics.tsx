import { createFileRoute } from "@tanstack/react-router";
import { StatisticsTab } from "@/features/statistics/statistics-tab";
import { validateStatisticsSearch } from "@/features/statistics/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/statistics",
)({
	validateSearch: validateStatisticsSearch,
	component: function Statistics() {
		const { project, name } = Route.useParams();
		const { group, series } = Route.useSearch();
		const navigate = Route.useNavigate();
		return (
			<StatisticsTab
				project={project}
				name={name}
				group={group}
				series={series}
				onGroupChange={(next) =>
					navigate({ search: { group: next }, resetScroll: false })
				}
				onSeriesChange={(next, replace) =>
					navigate({ search: next, replace, resetScroll: false })
				}
			/>
		);
	},
});
