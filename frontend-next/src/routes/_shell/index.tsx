import { createFileRoute } from "@tanstack/react-router";
import { HomePage } from "@/features/home/home-page";
import { recentProjectsQueryOptions } from "@/features/home/recent-projects";
import { recentRunsQueryOptions } from "@/features/home/recent-runs";

export const Route = createFileRoute("/_shell/")({
	// One chunk for both: split apart, the plugin drops the import they share.
	codeSplitGroupings: [["component", "pendingComponent"]],
	// Settled, not all: a failed read shows as an error in its own section.
	loader: ({ context: { queryClient } }) =>
		Promise.allSettled([
			queryClient.ensureQueryData(recentRunsQueryOptions()),
			queryClient.ensureQueryData(recentProjectsQueryOptions()),
		]),
	component: HomePage,
	pendingComponent: HomePage,
});
