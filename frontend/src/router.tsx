import type { QueryClient } from "@tanstack/react-query";
import {
	createRouter as createTanStackRouter,
	parseSearchWith,
	type RouterHistory,
} from "@tanstack/react-router";
import { ErrorPage } from "@/features/shell/error-page";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";

const parseJson = parseSearchWith(JSON.parse);

const parseSearch = (text: string) => {
	const query: Record<string, unknown> = parseJson(text);
	const raw = new URLSearchParams(text).get("search");
	if (raw !== null && typeof query.search !== "string") query.search = raw;
	return query;
};

export function getRouter(
	queryClient: QueryClient = createQueryClient(),
	history?: RouterHistory,
) {
	const router = createTanStackRouter({
		routeTree,
		context: { queryClient },
		history,
		parseSearch,
		basepath: import.meta.env.BASE_URL,
		scrollRestoration: true,
		defaultPreload: "intent",
		defaultPreloadStaleTime: 0,
		defaultPendingMs: 300,
		defaultErrorComponent: ErrorPage,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
