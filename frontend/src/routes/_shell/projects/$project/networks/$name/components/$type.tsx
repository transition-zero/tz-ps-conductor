import { createFileRoute, notFound } from "@tanstack/react-router";
import { ComponentsPage } from "@/features/components/components-page";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	hasTypePage,
	loadComponentTypes,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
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
		if (
			!(await hasTypePage(
				context.queryClient,
				network.framework,
				types,
				params.type,
			))
		) {
			throw notFound();
		}
		return { framework: network.framework };
	},
	// Not awaited: the page draws its list and card while the rows load.
	loader: ({ context: { queryClient, framework }, params }) => {
		if (params.type === CUSTOM_CONSTRAINTS) return;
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
