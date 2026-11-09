import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_shell/")({ component: Home });

function Home() {
	return (
		<main>
			<h1>Composer</h1>
		</main>
	);
}
