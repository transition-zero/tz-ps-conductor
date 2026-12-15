import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { ThemeProvider } from "@/components/theme-provider";
import { ProductTips } from "@/features/product-tips/product-tips";
import { RunEndTracking } from "@/features/product-tips/run-end-tracking";
import {
	ErrorPageCodeLoad,
	ErrorPageWindow,
} from "@/features/shell/error-page";
import { useCodeLoadFailed } from "@/features/shell/use-code-load-failed";
import { TooltipProvider } from "@/ui/tooltip";
import "@/styles.css";

export interface RouterContext {
	queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
	errorComponent: ErrorPageWindow,
});

function RootComponent() {
	const { queryClient } = Route.useRouteContext();
	const codeLoadFailed = useCodeLoadFailed();
	return (
		<QueryClientProvider client={queryClient}>
			<ThemeProvider>
				<TooltipProvider>
					{/* Kept mounted under the reload page, so a failed hover preload loses nothing. */}
					<div className="contents" inert={codeLoadFailed}>
						<Outlet />
					</div>
					{codeLoadFailed && <ErrorPageCodeLoad />}
					<ProductTips />
					<RunEndTracking />
				</TooltipProvider>
			</ThemeProvider>
		</QueryClientProvider>
	);
}
