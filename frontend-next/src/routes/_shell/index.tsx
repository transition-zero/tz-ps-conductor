import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_shell/")({
	staticData: { page: "home" },
	component: Home,
});

function Home() {
	const { t } = useLingui();
	return (
		<section className="flex flex-col gap-4 p-6">
			<h1 className="font-heading text-2xl font-semibold">{t`Composer`}</h1>
		</section>
	);
}
