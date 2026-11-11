import { createFileRoute } from "@tanstack/react-router";
import { HomePage } from "@/features/home/home-page";
import { recentProjectsQueryOptions } from "@/features/home/recent-projects";
import { recentRunsQueryOptions } from "@/features/home/recent-runs";

export const Route = createFileRoute("/_shell/")({
	loader: ({ context: { queryClient } }) => {
		void queryClient.prefetchQuery(recentRunsQueryOptions());
		void queryClient.prefetchQuery(recentProjectsQueryOptions());
	},
	component: HomePage,
});
