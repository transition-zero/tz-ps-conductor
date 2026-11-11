import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

// The condition is constant in a build, so the panels' chunk is never emitted.
const DevToolsPanels =
	import.meta.env.DEV && import.meta.env.VITE_TANSTACK_DEVTOOLS === "true"
		? lazy(() => import("./devtools-panels"))
		: null;

export function DevTools(props: {
	queryClient: QueryClient;
	router: AnyRouter;
}) {
	if (!DevToolsPanels) return null;
	return (
		<Suspense>
			<DevToolsPanels {...props} />
		</Suspense>
	);
}
