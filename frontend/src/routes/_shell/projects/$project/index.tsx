import { createFileRoute, notFound } from "@tanstack/react-router";
import { getGetProjectQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	ProjectPage,
	projectNetworksQueryOptions,
} from "@/features/projects/project-page";
import { validateProjectSearch } from "@/features/projects/utils";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute("/_shell/projects/$project/")({
	codeSplitGroupings: [["component", "pendingComponent"]],
	validateSearch: validateProjectSearch,
	beforeLoad: async ({ context, params }) => {
		try {
			await queryAgainIfCancelled(context.queryClient, {
				...getGetProjectQueryOptions(params.project),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();
			throw error;
		}
	},
	loader: ({ context: { queryClient }, params, cause }) =>
		cause === "enter"
			? Promise.allSettled([
					queryClient.query({
						...projectNetworksQueryOptions(params.project),
						staleTime: "static",
					}),
				])
			: undefined,
	component: ProjectPage,
	pendingComponent: ProjectPage,
});
