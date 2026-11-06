import { QueryClient } from "@tanstack/react-query";
import {
	createRouter as createTanStackRouter,
	parseSearchWith,
	type RouterHistory,
	stringifySearchWith,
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

// Throws on anything but a quoted string, which leaves a bare value as typed:
// JSON.parse would round an all-digit id above Number.MAX_SAFE_INTEGER.
function parseQuotedString(value: string): string {
	const parsed: unknown = JSON.parse(value);
	if (typeof parsed !== "string") {
		throw new TypeError("not a quoted string");
	}
	return parsed;
}

export function getRouter(
	queryClient: QueryClient = createQueryClient(),
	history?: RouterHistory,
) {
	const router = createTanStackRouter({
		routeTree,
		context: { queryClient },
		history,
		parseSearch: parseSearchWith(parseQuotedString),
		stringifySearch: stringifySearchWith(JSON.stringify, parseQuotedString),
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
