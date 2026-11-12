import { useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { TopBar } from "./top-bar";
import { WorkspaceTabs } from "./workspace-tabs";

export function ShellFrame({ children }: { children: ReactNode }) {
	const { name } = useParams({ strict: false });
	return (
		<div className="flex min-h-svh flex-col">
			<div className="sticky top-0 z-30 bg-background">
				<TopBar />
				{name === undefined && <WorkspaceTabs />}
			</div>
			<main className="flex flex-1 flex-col">{children}</main>
		</div>
	);
}
