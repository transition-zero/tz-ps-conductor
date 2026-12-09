import { useRouter, useRouterState } from "@tanstack/react-router";

/** Whether the grid shows only the rows the draft changes; never on an earlier version. */
export function useChangedOnly(version: string | undefined): boolean {
	const router = useRouter();
	const search = useRouterState({
		select: () => router.history.location.search,
	});
	return version === undefined && new URLSearchParams(search).has("changed");
}
