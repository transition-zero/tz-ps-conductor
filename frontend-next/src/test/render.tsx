import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render as rtlRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { i18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import { getRouter } from "@/router";
import { Toaster } from "@/ui/toast";

function Providers({
	client,
	children,
}: {
	client: QueryClient;
	children: ReactNode;
}) {
	return (
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		</I18nProvider>
	);
}

const createTestQueryClient = () =>
	new QueryClient({
		defaultOptions: {
			queries: {
				...createQueryClient().getDefaultOptions().queries,
				retry: false,
			},
		},
	});

export function renderWithQuery(ui: ReactElement) {
	const queryClient = createTestQueryClient();
	const wrap = (element: ReactElement) => (
		<Providers client={queryClient}>{element}</Providers>
	);
	const result = rtlRender(wrap(ui));
	return {
		queryClient,
		...result,
		rerender: (next: ReactElement) => result.rerender(wrap(next)),
	};
}

// The app's own router, so a screen test runs its route's loader and layout under the
// app's options. A feature test may not import src/router.tsx itself.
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
		<Providers client={queryClient}>
			<Toaster>
				<RouterProvider router={router} />
			</Toaster>
		</Providers>,
	);
	await act(() => router.load());

	return { queryClient, router, ...result };
}

export * from "@testing-library/react";
export { default as userEvent } from "@testing-library/user-event";
