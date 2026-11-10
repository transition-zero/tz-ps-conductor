import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";
import { ThemeToggle } from "@/components/theme-toggle";

export const Route = createFileRoute("/_shell/")({ component: Home });

function Home() {
	const { t } = useLingui();
	return (
		<section className="flex flex-col gap-4 p-6">
			<header className="flex items-center justify-between">
				<h1 className="font-heading text-2xl font-semibold">{t`Composer`}</h1>
				<ThemeToggle />
			</header>
		</section>
	);
}
