import { createFileRoute } from "@tanstack/react-router";
import { StatisticsTab } from "@/features/statistics/statistics-tab";
import { validateStatisticsSearch } from "@/features/statistics/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/statistics",
)({
	validateSearch: validateStatisticsSearch,
	component: function Statistics() {
		const { project, name } = Route.useParams();
		const search = Route.useSearch();
		const navigate = Route.useNavigate();
		return (
			<StatisticsTab
				project={project}
				name={name}
				search={search}
				onSearchChange={(change, replace) =>
					navigate({
						search: (previous) => ({ ...previous, ...change }),
						replace,
						resetScroll: false,
					})
				}
			/>
		);
	},
});
