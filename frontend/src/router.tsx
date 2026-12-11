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

// Typed text, which JSON would read as a number or a boolean.
const TEXT_PARAMS = ["search", "wsearch"];

const parseSearch = (text: string) => {
	const query: Record<string, unknown> = parseJson(text);
	const params = new URLSearchParams(text);
	for (const key of TEXT_PARAMS) {
		const raw = params.get(key);
		if (raw !== null && typeof query[key] !== "string") query[key] = raw;
	}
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
