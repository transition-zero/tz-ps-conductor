import { Link, Outlet } from "@tanstack/react-router";
import { Explorer } from "#/features/explorer/explorer";
import { AppMark } from "#/ui/components/app-mark";
import { AppShell } from "#/ui/components/app-shell";
import { ThemeToggle } from "#/ui/components/theme-toggle";
import { ShellBreadcrumbs } from "./shell-breadcrumbs";

export function ShellLayout() {
	return (
		<AppShell
			brand={
				<Link to="/projects" className="flex items-center gap-2">
					<AppMark className="size-[18px] shrink-0 text-primary dark:text-foreground" />
					<span className="group-data-collapsed/rail:sr-only">Composer</span>
				</Link>
			}
			rail={<Explorer />}
			breadcrumbs={<ShellBreadcrumbs />}
			actions={<ThemeToggle />}
		>
			<Outlet />
		</AppShell>
	);
}
