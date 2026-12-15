import { useParams } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { NetworkFileDrop } from "@/features/networks/network-file-drop";
import { TopBar } from "@/features/shell/top-bar";
import { WindowDrop } from "@/features/shell/window-drop";
import { WorkspaceTabs } from "@/features/shell/workspace-tabs";

export function ShellFrame({ children }: { children: ReactNode }) {
	const { name, workflow } = useParams({ strict: false });
	const inEditor = workflow !== undefined;
	return (
		<WindowDrop>
			<NetworkFileDrop />
			<div
				className="flex min-h-svh flex-col"
				style={
					{ "--shell-height": inEditor ? "3rem" : "5.875rem" } as CSSProperties
				}
			>
				<div className="sticky top-0 z-40">
					<TopBar />
					{name === undefined && !inEditor && <WorkspaceTabs />}
				</div>
				<main className="flex flex-1 flex-col">{children}</main>
			</div>
		</WindowDrop>
	);
}
