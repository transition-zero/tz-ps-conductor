import { useLingui } from "@lingui/react/macro";
import { useMatches } from "@tanstack/react-router";

type Page =
	| "home"
	| "projects"
	| "overview"
	| "map"
	| "components"
	| "visualisation"
	| "history"
	| "solve";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		page?: Page;
	}
}

export function usePageTitle() {
	const { t } = useLingui();
	const page = useMatches({
		select: (matches) => matches.at(-1)?.staticData.page,
	});
	const titles: Record<Page, string> = {
		home: t`Home`,
		projects: t`Projects`,
		overview: t`Overview`,
		map: t`Map`,
		components: t`Components`,
		visualisation: t`Visualisation`,
		history: t`History`,
		solve: t`Solve`,
	};
	return page === undefined ? undefined : titles[page];
}

export function Placeholder() {
	const { t } = useLingui();
	return (
		<section className="flex flex-col gap-2 p-6">
			<h1 className="font-heading text-2xl font-semibold">{usePageTitle()}</h1>
			<p className="text-foreground-secondary">{t`Coming soon`}</p>
		</section>
	);
}
