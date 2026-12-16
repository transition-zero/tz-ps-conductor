import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createBrowserHistory,
	createMemoryHistory,
	isNotFound,
	RouterProvider,
} from "@tanstack/react-router";
import { act, render as rtlRender } from "@testing-library/react";
import type { ErrorInfo, ReactElement, ReactNode } from "react";
import { onTestFinished } from "vitest";
import { draftLocksDecided } from "@/features/drafts/draft-lock";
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

// React logs every error a boundary catches, and the router throws its not-found to
// draw the not-found page.
function onCaughtError(error: unknown, { componentStack }: ErrorInfo) {
	if (isNotFound(error)) return;
	console.error(error, componentStack);
}

export function renderWithQuery(ui: ReactElement) {
	const queryClient = createTestQueryClient();
	const wrap = (element: ReactElement) => (
		<Providers client={queryClient}>{element}</Providers>
	);
	const result = rtlRender(wrap(ui), { onCaughtError });
	return {
		queryClient,
		...result,
		rerender: (next: ReactElement) => result.rerender(wrap(next)),
	};
}

// The app's own router, so a screen test runs its route's loader and layout under the
// app's options. A feature test may not import src/router.tsx itself.
// `browser` runs on the window's history, whose Back and Forward a blocker can stop,
// as the memory history's cannot.
export async function renderWithRouter({
	initialLocation,
	browser = false,
}: {
	initialLocation: string;
	browser?: boolean;
}) {
	const queryClient = createTestQueryClient();
	let history = createMemoryHistory({ initialEntries: [initialLocation] });
	if (browser) {
		const previous = window.history.state;
		const previousUrl = window.location.href;
		window.history.replaceState(null, "", initialLocation);
		history = createBrowserHistory();
		onTestFinished(() => {
			history.destroy();
			window.history.replaceState(previous, "", previousUrl);
		});
	}
	const router = getRouter(queryClient, history);

	const result = rtlRender(
		<Providers client={queryClient}>
			<Toaster>
				<RouterProvider router={router} />
			</Toaster>
		</Providers>,
		{ onCaughtError },
	);
	// Not inside act: a test that holds a read starts this without awaiting it, and
	// React warns of every update while an act is open over a findBy or waitFor.
	await router.load();
	await act(async () => draftLocksDecided());

	return { queryClient, router, ...result };
}

export * from "@testing-library/react";
export { default as userEvent } from "@testing-library/user-event";
