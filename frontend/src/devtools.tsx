import { TanStackDevtools } from "@tanstack/react-devtools";
import type { QueryClient } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import type { AnyRouter } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

export function DevTools({
	queryClient,
	router,
}: {
	queryClient: QueryClient;
	router: AnyRouter;
}) {
	if (
		!import.meta.env.DEV ||
		import.meta.env.VITE_TANSTACK_DEVTOOLS !== "true"
	) {
		return null;
	}
	return (
		<TanStackDevtools
			config={{ position: "bottom-right", hideUntilHover: true }}
			plugins={[
				{
					name: "TanStack Query",
					render: <ReactQueryDevtoolsPanel client={queryClient} />,
				},
				{
					name: "TanStack Router",
					render: <TanStackRouterDevtoolsPanel router={router} />,
				},
			]}
		/>
	);
}
