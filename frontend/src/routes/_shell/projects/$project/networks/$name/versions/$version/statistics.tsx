import { createFileRoute, notFound } from "@tanstack/react-router";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { StatisticsTab } from "@/features/statistics/statistics-tab";
import { validateStatisticsSearch } from "@/features/statistics/utils";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/statistics",
)({
	validateSearch: validateStatisticsSearch,
	beforeLoad: async ({ context, params }) => {
		try {
			await queryAgainIfCancelled(context.queryClient, {
				...networkOverviewQueryOptions(
					params.project,
					params.name,
					params.version,
				),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}
	},
	component: function VersionStatistics() {
		const { project, name, version } = Route.useParams();
		const { group, series } = Route.useSearch();
		const navigate = Route.useNavigate();
		return (
			<StatisticsTab
				project={project}
				name={name}
				version={version}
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
