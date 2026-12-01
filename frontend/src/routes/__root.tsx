import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { ThemeProvider } from "@/components/theme-provider";
import { ProductTips } from "@/features/product-tips/product-tips";
import { RunEndTracking } from "@/features/product-tips/run-end-tracking";
import { TooltipProvider } from "@/ui/tooltip";
import "@/styles.css";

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
					<Outlet />
					<ProductTips />
					<RunEndTracking />
				</TooltipProvider>
			</ThemeProvider>
		</QueryClientProvider>
	);
}
