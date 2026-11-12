import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

type Page =
	| "projects"
	| "overview"
	| "map"
	| "components"
	| "visualisation"
	| "history"
	| "solve";

export function Placeholder({
	page,
	title,
}: {
	page: Page;
	title?: ReactNode;
}) {
	const { t } = useLingui();
	const titles: Record<Page, string> = {
		projects: t`Projects`,
		overview: t`Overview`,
		map: t`Map`,
		components: t`Components`,
		visualisation: t`Visualisation`,
		history: t`History`,
		solve: t`Solve`,
	};
	return (
		<section className="flex flex-col gap-2 p-6">
			<h1 className="font-heading text-title font-semibold">
				{title ?? titles[page]}
			</h1>
			<p className="text-foreground-secondary">{t`Coming soon`}</p>
		</section>
	);
}
