import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";
import { rememberNetwork } from "@/features/palette/recent-networks";
import { NetworkTabs } from "@/features/shell/network-tabs";
import { isApiNotFound } from "@/lib/errors";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name",
)({
	beforeLoad: async ({ context, params }) => {
		try {
			await context.queryClient.query({
				...getGetNetworkQueryOptions(params.project, params.name),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}
	},
	component: NetworkLayout,
});

function NetworkLayout() {
	const { project, name } = Route.useParams();
	useEffect(() => rememberNetwork({ project, name }), [project, name]);
	return (
		<>
			<NetworkTabs />
			<Outlet />
		</>
	);
}
