import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render as rtlRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

// Retries would stall a test behind MSW's error responses rather than failing it.
function createTestQueryClient() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 0 } },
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

export * from "@testing-library/react";
export { default as userEvent } from "@testing-library/user-event";
