import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render as rtlRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { getRouter } from "#/router";

// Retries would stall a test behind MSW's error responses rather than failing it.
// staleTime matches the app's: at 0, a component mounting after a prefetch has
// resolved refetches, and a test counting requests fails on a slow runner.
function createTestQueryClient() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
	});
}

export function renderWithQuery(ui: ReactElement) {
	const queryClient = createTestQueryClient();

	function Wrapper({ children }: { children: ReactNode }) {
		return (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
	}

	return { queryClient, ...rtlRender(ui, { wrapper: Wrapper }) };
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
