import { createFileRoute } from "@tanstack/react-router";
import {
	NetworksPage,
	networksQueryOptions,
} from "@/features/networks/networks-page";
import { validateNetworksSearch } from "@/features/networks/utils";

export const Route = createFileRoute("/_shell/networks")({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: validateNetworksSearch,
	loaderDeps: ({ search }) => search,
	loader: ({ context: { queryClient }, deps, cause }) =>
		cause === "enter"
			? Promise.allSettled([
					queryClient.query({
						...networksQueryOptions(deps),
						staleTime: "static",
					}),
				])
			: undefined,
	component: NetworksPage,
	pendingComponent: NetworksPage,
});
