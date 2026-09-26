// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md as
// the resizable rail, header row and content panel Scenario Builder's shell composes. `shadcn add` never touches it.
import { SidebarSimpleIcon } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { Button } from "./button";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "./resizable";
import { SidebarProvider } from "./sidebar";

const RAIL_COLLAPSED_PX = 56;

export interface AppShellProps {
	brand: ReactNode;
	rail: ReactNode;
	breadcrumbs: ReactNode;
	actions: ReactNode;
	children: ReactNode;
}

export function AppShell({
	brand,
	rail,
	breadcrumbs,
	actions,
	children,
}: AppShellProps) {
	const layout = useDefaultLayout({ id: "shell" });
	const railPanel = usePanelRef();
	const [railOpen, setRailOpen] = useState(true);

	const setRail = (open: boolean) => {
		setRailOpen(open);
		if (open) {
			railPanel.current?.expand();
		} else {
			railPanel.current?.collapse();
		}
	};

	return (
		<SidebarProvider
			open={railOpen}
			onOpenChange={setRail}
			className="h-svh min-h-0 overflow-hidden p-2"
		>
			<ResizablePanelGroup orientation="horizontal" {...layout}>
				<ResizablePanel
					id="rail"
					panelRef={railPanel}
					collapsible
					collapsedSize={RAIL_COLLAPSED_PX}
					minSize={180}
					defaultSize={240}
					maxSize={320}
					groupResizeBehavior="preserve-pixel-size"
					onResize={(size) => setRailOpen(size.inPixels > RAIL_COLLAPSED_PX)}
				>
					<aside
						data-collapsed={railOpen ? undefined : ""}
						className="group/rail flex h-full flex-col gap-2 overflow-hidden"
					>
						<div className="flex h-9 shrink-0 items-center gap-2 px-3 font-medium text-sm group-data-collapsed/rail:justify-center group-data-collapsed/rail:px-0">
							{brand}
						</div>
						<div className="flex min-h-0 flex-1 flex-col group-data-collapsed/rail:hidden">
							{rail}
						</div>
					</aside>
				</ResizablePanel>
				<ResizableHandle className="w-2 bg-transparent" />
				<ResizablePanel
					id="body"
					className="flex h-full min-h-0 flex-col gap-2 overflow-hidden"
				>
					<header className="flex h-9 shrink-0 items-center justify-between gap-2 px-1">
						<div className="flex min-w-0 items-center gap-1">
							<Button
								variant="ghost"
								size="icon"
								aria-label={railOpen ? "Hide sidebar" : "Show sidebar"}
								aria-expanded={railOpen}
								className="aria-expanded:not-hover:bg-transparent"
								onClick={() => setRail(!railOpen)}
							>
								<SidebarSimpleIcon />
							</Button>
							{breadcrumbs}
						</div>
						<div className="flex items-center gap-3">{actions}</div>
					</header>
					<main className="@container/main relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-content">
						{children}
					</main>
				</ResizablePanel>
			</ResizablePanelGroup>
		</SidebarProvider>
	);
}
