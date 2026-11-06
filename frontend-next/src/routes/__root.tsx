import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { ThemeProvider } from "@/ui/components/theme-provider";
import { Toaster } from "@/ui/components/toast";
import { TooltipProvider } from "@/ui/components/tooltip";
import "@/ui/styles.css";

export interface RouterContext {
	queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
});

function RootComponent() {
	const { queryClient } = Route.useRouteContext();
	return (
		<QueryClientProvider client={queryClient}>
			<ThemeProvider>
				<TooltipProvider>
					<Toaster>
						<Outlet />
					</Toaster>
				</TooltipProvider>
			</ThemeProvider>
		</QueryClientProvider>
	);
}
