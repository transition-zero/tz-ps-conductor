import { createFileRoute, notFound } from "@tanstack/react-router";
import {
	ComponentsPage,
	componentSeriesQueryOptions,
} from "@/features/components/components-page";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	loadComponentTypes,
} from "@/features/components/utils";
import { readComponentTypeSearch } from "@/features/shell/tab-links";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type",
)({
	validateSearch: readComponentTypeSearch,
	beforeLoad: async ({ context, params }) => {
		const { network, types } = await loadComponentTypes(
			context.queryClient,
			params.project,
			params.name,
		);
		if (!types.some(({ url_token }) => url_token === params.type)) {
			throw notFound();
		}
		return { framework: network.framework };
	},
	// Not awaited: the page draws its list and card while the rows load.
	loader: ({ context: { queryClient, framework }, params }) => {
		void queryClient.prefetchQuery(
			componentTypeQueryOptions(framework, params.type),
		);
		// The series are read at the version the rows answer with; a failed read
		// shows in the page, which reads both again.
		void queryClient
			.fetchQuery(
				componentRowsQueryOptions(params.project, params.name, params.type),
			)
			.then((page) =>
				queryClient.prefetchQuery(
					componentSeriesQueryOptions(
						params.project,
						params.name,
						page.version_id,
					),
				),
			)
			.catch(() => {});
	},
	component: function Components() {
		const { project, name, type } = Route.useParams();
		return <ComponentsPage project={project} name={name} type={type} />;
	},
});
