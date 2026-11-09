import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/_shell/$")({
	loader: () => {
		throw notFound();
	},
});
