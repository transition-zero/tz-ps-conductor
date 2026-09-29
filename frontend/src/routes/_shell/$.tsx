import { createFileRoute, notFound } from "@tanstack/react-router";
import { ShellNotFound } from "#/features/shell/shell-not-found";

export const Route = createFileRoute("/_shell/$")({
	loader: () => {
		throw notFound();
	},
	notFoundComponent: ShellNotFound,
});
