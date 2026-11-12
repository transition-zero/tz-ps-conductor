import type { QueryClient } from "@tanstack/react-query";
import {
	createRouter as createTanStackRouter,
	type RouterHistory,
} from "@tanstack/react-router";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "./routeTree.gen";

export function getRouter(
	queryClient: QueryClient = createQueryClient(),
	history?: RouterHistory,
) {
	const router = createTanStackRouter({
		routeTree,
		context: { queryClient },
		history,
		basepath: import.meta.env.BASE_URL,
		scrollRestoration: true,
		defaultPreload: "intent",
		defaultPreloadStaleTime: 0,
		defaultPendingMs: 300,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
