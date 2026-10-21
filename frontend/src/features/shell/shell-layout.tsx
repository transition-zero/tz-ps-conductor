import { Link, Outlet } from "@tanstack/react-router";
import { Explorer } from "#/features/explorer/explorer";
import { ImportNetworksHost } from "#/features/networks/import-networks-dialog";
import { NetworkDrop } from "#/features/networks/network-drop";
import { UpdateBanner } from "#/features/updates/update-banner";
import { AppMark } from "#/ui/components/app-mark";
import { AppShell } from "#/ui/components/app-shell";
import { ThemeToggle } from "#/ui/components/theme-toggle";
import { ShellBreadcrumbs } from "./shell-breadcrumbs";
import { WindowDrop } from "./window-drop";

export function ShellLayout() {
	return (
		<WindowDrop>
			<AppShell
				brand={
					<Link to="/projects" className="flex items-center gap-2">
						<AppMark className="size-4.5 shrink-0" />
						<span className="group-data-collapsed/rail:sr-only">Composer</span>
					</Link>
				}
				rail={<Explorer />}
				breadcrumbs={<ShellBreadcrumbs />}
				actions={<ThemeToggle />}
				banner={<UpdateBanner />}
			>
				<Outlet />
			</AppShell>
			<NetworkDrop />
			<ImportNetworksHost />
		</WindowDrop>
	);
}
