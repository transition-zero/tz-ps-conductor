import { createFileRoute } from "@tanstack/react-router";
import { FrameworksHome } from "#/features/frameworks/frameworks-home";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import { getListFrameworksSuspenseQueryOptions } from "#/sdk/generated/registry/registry";

export const Route = createFileRoute("/_shell/frameworks/")({
	loader: ({ context }) =>
		context.queryClient.ensureQueryData(
			getListFrameworksSuspenseQueryOptions(),
		),
	component: FrameworksHome,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});
