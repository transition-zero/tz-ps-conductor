import { Outlet } from "@tanstack/react-router";

export function ShellLayout() {
	return (
		<main className="@container/main flex h-svh flex-col">
			<Outlet />
		</main>
	);
}
