import { createFileRoute } from "@tanstack/react-router";
import { HomePage } from "@/features/home/home-page";
import { recentNetworksQueryOptions } from "@/features/home/recent-networks";
import { recentProjectsQueryOptions } from "@/features/home/recent-projects";
import { recentRunsQueryOptions } from "@/features/home/recent-runs";

export const Route = createFileRoute("/_shell/")({
	codeSplitGroupings: [["component", "pendingComponent"]],
	loader: ({ context: { queryClient } }) =>
		Promise.allSettled([
			queryClient.query({ ...recentRunsQueryOptions(), staleTime: "static" }),
			queryClient.query({
				...recentProjectsQueryOptions(),
				staleTime: "static",
			}),
			queryClient.query({
				...recentNetworksQueryOptions(),
				staleTime: "static",
			}),
		]),
	component: HomePage,
	pendingComponent: HomePage,
});
