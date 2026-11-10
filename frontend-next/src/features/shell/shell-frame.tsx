import type { ReactNode } from "react";

export function ShellFrame({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-svh flex-col">
			<header className="h-shell-top shrink-0 border-b bg-card" />
			<main className="flex flex-1 flex-col">{children}</main>
		</div>
	);
}
