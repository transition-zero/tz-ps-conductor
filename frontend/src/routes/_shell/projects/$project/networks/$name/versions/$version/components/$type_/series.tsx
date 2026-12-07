import { createFileRoute, redirect } from "@tanstack/react-router";
import { SeriesPage } from "@/features/series/series-page";
import { readSeriesSetSearch } from "@/features/series/series-set";
import { isShownSeriesPage } from "@/features/series/use-shown-series-page";
import { loadSeriesPage, prefetchSeriesPage } from "@/features/series/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/components/$type_/series",
)({
	validateSearch: readSeriesSetSearch,
	beforeLoad: async ({ context, params, search, cause, location }) => {
		const found = await loadSeriesPage(context.queryClient, {
			project: params.project,
			name: params.name,
			version: params.version,
			type: params.type,
			attribute: search.attribute,
			inPage: cause === "stay" && isShownSeriesPage(location.pathname),
		});
		if (found === "vanished") {
			const { attribute: _attribute, page: _page, ...rest } = search;
			throw redirect({
				to: "/projects/$project/networks/$name/versions/$version/components/$type/series",
				params,
				search: rest,
				replace: true,
			});
		}
	},
	loader: ({ context, params }) =>
		prefetchSeriesPage(context.queryClient, {
			project: params.project,
			name: params.name,
			version: params.version,
			type: params.type,
		}),
	component: function VersionSeries() {
		const { project, name, version, type } = Route.useParams();
		const search = Route.useSearch();
		const navigate = Route.useNavigate();
		return (
			<SeriesPage
				project={project}
				name={name}
				version={version}
				type={type}
				search={search}
				onSearch={(update, replace) =>
					void navigate({ search: (latest) => update(latest), replace })
				}
			/>
		);
	},
});
