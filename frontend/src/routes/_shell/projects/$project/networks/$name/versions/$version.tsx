import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version",
)({
	beforeLoad: async ({ context, params, location }) => {
		const { project, name, version } = params;
		let network: Network;
		try {
			[network] = await Promise.all([
				// A fresh network: a landed run moves the current version, and a cached one
				// would redirect away from the version asked for.
				queryAgainIfCancelled(context.queryClient, {
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				}),
				queryAgainIfCancelled(context.queryClient, {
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
			// Drops `versions/$version` from /projects/$project/networks/$name/versions/$version/…
			segments.splice(5, 2);
			throw redirect({
				href: `${segments.join("/")}${location.searchStr}${location.hash && `#${location.hash}`}`,
				replace: true,
			});
		}
	},
});
