import { createFileRoute } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	frameworkMethodsQueryOptions,
	latestRunQueryOptions,
} from "@/features/runs/utils";
import { SolvePage } from "@/features/solve/solve-page";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/solve",
)({
	loader: async ({ context: { queryClient }, params, cause }) => {
		if (cause !== "enter") return;
		const network = await queryClient.query({
			...getGetNetworkQueryOptions(params.project, params.name),
			staleTime: "static",
		});
		await Promise.allSettled([
			queryClient.query(latestRunQueryOptions(params.project, params.name)),
			queryClient.query(frameworkMethodsQueryOptions(network.framework)),
		]);
	},
	component: function Solve() {
		const { project, name } = Route.useParams();
		return <SolvePage project={project} name={name} />;
	},
	pendingComponent: () => null,
	pendingMinMs: 0,
});
