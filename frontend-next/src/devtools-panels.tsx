import { TanStackDevtools } from "@tanstack/react-devtools";
import type { QueryClient } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import type { AnyRouter } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

export default function DevToolsPanels({
	queryClient,
	router,
}: {
	queryClient: QueryClient;
	router: AnyRouter;
}) {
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
