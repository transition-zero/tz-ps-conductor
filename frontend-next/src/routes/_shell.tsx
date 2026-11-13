import { createFileRoute, Outlet } from "@tanstack/react-router";
import { CopyNetworkPicker } from "@/features/networks/copy-network-picker";
import { MakeCopyDialog } from "@/features/networks/make-copy-dialog";
import { NewBlankNetworkDialog } from "@/features/networks/new-blank-network-dialog";
import { ShellFrame } from "@/features/shell/shell-frame";
import { ShellNotFound } from "@/features/shell/shell-not-found";

// The router draws a not-found in place of this route's component, so it draws the
// frame again around it.
export const Route = createFileRoute("/_shell")({
	component: () => (
		<ShellFrame>
			<Outlet />
			<MakeCopyDialog />
			<NewBlankNetworkDialog />
			<CopyNetworkPicker />
		</ShellFrame>
	),
	notFoundComponent: () => (
		<ShellFrame>
			<ShellNotFound />
		</ShellFrame>
	),
});
