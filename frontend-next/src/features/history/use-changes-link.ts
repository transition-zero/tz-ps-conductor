import { linkOptions, useRouterState } from "@tanstack/react-router";

export function useChangesLink(project: string, name: string) {
	const openedFrom = useRouterState({
		select: ({ location }) => location.href,
	});
	return (pair: { from: string; to: string }) =>
		linkOptions({
			to: "/projects/$project/networks/$name/versions",
			params: { project, name },
			search: pair,
			state: { openedFrom },
		});
}
