import { useLingui } from "@lingui/react/macro";

type Page = "visualisation" | "solve";

export function Placeholder({ page }: { page: Page }) {
	const { t } = useLingui();
	const titles: Record<Page, string> = {
		visualisation: t`Visualisation`,
		solve: t`Solve`,
	};
	return (
		<section className="flex flex-col gap-2 p-6">
			<h1 className="font-heading text-2xl font-semibold">{titles[page]}</h1>
			<p className="text-foreground-secondary">{t`Coming soon`}</p>
		</section>
	);
}
