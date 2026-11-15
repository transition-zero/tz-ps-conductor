import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { SubmitOnModEnter } from "#/features/forms/submit-on-mod-enter";
import { ProductTips } from "#/features/product-tips/product-tips";
import { RunEndTracking } from "#/features/product-tips/run-ends";
import { Toaster } from "#/ui/components/sonner";
import { ThemeProvider } from "#/ui/components/theme-provider";
import { TooltipProvider } from "#/ui/components/tooltip";

import "../ui/styles.css";

export interface RouterContext {
	queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
});

function RootComponent() {
	return (
		<ThemeProvider>
			<TooltipProvider>
				<Outlet />
				<ProductTips />
				<RunEndTracking />
				<SubmitOnModEnter />
				<Toaster
					position="bottom-left"
					offset={{ bottom: 96, left: 24 }}
					mobileOffset={{ bottom: 96, left: 24 }}
					closeButton
				/>
			</TooltipProvider>
		</ThemeProvider>
	);
}
