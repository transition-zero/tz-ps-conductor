import { useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { TopBar } from "@/features/shell/top-bar";
import { WorkspaceTabs } from "@/features/shell/workspace-tabs";

export function ShellFrame({ children }: { children: ReactNode }) {
	const { name } = useParams({ strict: false });
	return (
		<div className="flex min-h-svh flex-col">
			<TopBar />
			{name === undefined && <WorkspaceTabs />}
			<main className="flex flex-1 flex-col">{children}</main>
		</div>
	);
}
