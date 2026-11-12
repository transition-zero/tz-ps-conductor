import { QueryClient } from "@tanstack/react-query";
import {
	createRouter as createTanStackRouter,
	type RouterHistory,
} from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter(
	queryClient: QueryClient = new QueryClient(),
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
		// A local backend answers well inside 300ms, so the desktop app never shows a
		// pending component; a hosted one that misses it shows it for at least the default
		// pendingMinMs (500ms), so it never flashes.
		defaultPendingMs: 300,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
