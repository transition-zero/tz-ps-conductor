import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { isApiNotFound } from "@/lib/errors";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version",
)({
	beforeLoad: async ({ context, params, location }) => {
		const { project, name, version } = params;
		let network: Network;
		try {
			[network] = await Promise.all([
				context.queryClient.query({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				}),
				context.queryClient.query({
					...getGetNetworkVersionQueryOptions(project, name, version),
					staleTime: "static",
				}),
			]);
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}

		if (network.version_id === version) {
			const segments = location.pathname.split("/");
			segments.splice(5, 2);
			throw redirect({
				href: `${segments.join("/")}${location.searchStr}${location.hash && `#${location.hash}`}`,
				replace: true,
			});
		}
	},
});
