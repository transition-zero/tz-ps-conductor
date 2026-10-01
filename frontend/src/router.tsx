import { QueryClient } from "@tanstack/react-query";
import {
	createRouter as createTanStackRouter,
	type RouterHistory,
} from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function createQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				staleTime: 30_000,
				retry: (failureCount, error) => {
					const status = (error as { status?: number }).status;
					if (status !== undefined && status >= 400 && status < 500) {
						return false;
					}
					return failureCount < 2;
				},
			},
		},
	});
}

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
		// At the defaults (1000 and 500) a first load is a blank page until every
		// matched loader settles or a second passes.
		defaultPendingMs: 0,
		defaultPendingMinMs: 0,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
