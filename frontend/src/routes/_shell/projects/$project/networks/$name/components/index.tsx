import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { firstType, loadComponentTypes } from "@/features/components/utils";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/",
)({
	beforeLoad: async ({ context, params }) => {
		const { network, types } = await loadComponentTypes(
			context.queryClient,
			params.project,
			params.name,
		);
		const type = firstType(types, network.component_counts ?? {});
		if (type === undefined) throw notFound();
		throw redirect({
			to: "/projects/$project/networks/$name/components/$type",
			params: { ...params, type },
			replace: true,
		});
	},
});
