import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_shell/")({ component: Home });

function Home() {
	const { t } = useLingui();
	return (
		<main>
			<h1>{t`Composer`}</h1>
		</main>
	);
}
