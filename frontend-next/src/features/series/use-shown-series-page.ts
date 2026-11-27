import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

// The path the series page shows, so its loader can tell a step within the page from
// arriving on another page of the same route, such as another version's.
let shownPath: string | undefined;

/** Whether the series page now shown is at `pathname`. */
export const isShownSeriesPage = (pathname: string) => shownPath === pathname;

/** Records the series page's path while it is shown. */
export function useShownSeriesPage(): void {
	// The resolved location: the router's own moves to a navigation's destination
	// before its loader runs.
	const pathname = useRouterState({
		select: (state) => state.resolvedLocation?.pathname,
	});
	useEffect(() => {
		if (pathname === undefined) return;
		shownPath = pathname;
		return () => {
			if (shownPath === pathname) shownPath = undefined;
		};
	}, [pathname]);
}
