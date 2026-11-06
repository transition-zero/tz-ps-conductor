import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render as rtlRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { createQueryClient, getRouter } from "@/router";

// The app's client, so its staleTime cannot drift from the app's. Retries would stall
// a test behind MSW's error responses rather than failing it.
function createTestQueryClient() {
	const queryClient = createQueryClient();
	queryClient.setDefaultOptions({
		queries: { ...queryClient.getDefaultOptions().queries, retry: false },
	});
	return queryClient;
}

function QueryWrapper({
	client,
	children,
}: {
	client: QueryClient;
	children: ReactNode;
}) {
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function renderWithQuery(ui: ReactElement) {
	const queryClient = createTestQueryClient();
	const wrap = (element: ReactElement) => (
		<QueryWrapper client={queryClient}>{element}</QueryWrapper>
	);
	const result = rtlRender(wrap(ui));
	return {
		queryClient,
		...result,
		rerender: (next: ReactElement) => result.rerender(wrap(next)),
	};
}

// The app's own router, so a screen test runs its route's loader, layout and error
// handling under the app's pending and preload options. A feature test may not
// import src/router.tsx itself.
export async function renderWithRouter({
	initialLocation,
}: {
	initialLocation: string;
}) {
	const queryClient = createTestQueryClient();
	const router = getRouter(
		queryClient,
		createMemoryHistory({ initialEntries: [initialLocation] }),
	);

	const result = rtlRender(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await act(() => router.load());

	return { queryClient, router, ...result };
}

export * from "@testing-library/react";
export { default as userEvent } from "@testing-library/user-event";
