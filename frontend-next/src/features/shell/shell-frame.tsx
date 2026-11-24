import { useParams } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { TopBar } from "@/features/shell/top-bar";
import { WorkspaceTabs } from "@/features/shell/workspace-tabs";

export function ShellFrame({ children }: { children: ReactNode }) {
	const { name, workflow } = useParams({ strict: false });
	return (
		<div
			className="flex min-h-svh flex-col"
			style={{ "--shell-height": "5.875rem" } as CSSProperties}
		>
			<div className="sticky top-0 z-40">
				<TopBar />
				{name === undefined && workflow === undefined && <WorkspaceTabs />}
			</div>
			<main className="flex flex-1 flex-col">{children}</main>
		</div>
	);
}
