// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. The
// resizable rail, header row and content panel Conductor's shell composes.
// `shadcn add` never touches it.
import { SidebarSimpleIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { type ReactNode, useMemo, useState } from "react";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { Button } from "./button";
import { PageHeaderSlotsProvider } from "./page-header";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "./resizable";
import { SidebarProvider } from "./sidebar";

const RAIL_COLLAPSED_PX = 0;
const RAIL_DEFAULT_PX = 240;
// After a reload in the collapsed state the saved layout holds only the collapsed
// width, so `expand()` would fall back to `minSize`. The last open width is kept here.
const RAIL_WIDTH_KEY = "shell:rail-width";

// Touching `localStorage` throws in a private window or with site data blocked, and
// `useDefaultLayout` reads it unguarded, so the shell keeps its layout in memory then.
// A write can fail while reads succeed (quota), so memory is read first.
const sessionMemory = new Map<string, string>();
const shellStorage = {
	getItem(key: string) {
		const kept = sessionMemory.get(key);
		if (kept !== undefined) {
			return kept;
		}
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	setItem(key: string, value: string) {
		try {
			localStorage.setItem(key, value);
			sessionMemory.delete(key);
		} catch {
			sessionMemory.set(key, value);
		}
	},
};

function readRailWidth() {
	const width = Number(shellStorage.getItem(RAIL_WIDTH_KEY));
	return width > RAIL_COLLAPSED_PX ? width : RAIL_DEFAULT_PX;
}

function writeRailWidth(width: number) {
	shellStorage.setItem(RAIL_WIDTH_KEY, String(Math.round(width)));
}

export interface AppShellProps {
	brand: ReactNode;
	rail: ReactNode;
	breadcrumbs: ReactNode;
	actions: ReactNode;
	banner?: ReactNode;
	children: ReactNode;
}

export function AppShell({
	brand,
	rail,
	breadcrumbs,
	actions,
	banner,
	children,
}: AppShellProps) {
	const layout = useDefaultLayout({ id: "shell", storage: shellStorage });
	const railPanel = usePanelRef();
	const [railOpen, setRailOpen] = useState(true);
	const [pageActions, setPageActions] = useState<HTMLElement | null>(null);
	const [pageDetails, setPageDetails] = useState<HTMLElement | null>(null);
	const slots = useMemo(
		() => ({ actions: pageActions, details: pageDetails }),
		[pageActions, pageDetails],
	);

	const setRail = (open: boolean) => {
		setRailOpen(open);
		if (open) {
			railPanel.current?.resize(readRailWidth());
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
					defaultSize={RAIL_DEFAULT_PX}
					maxSize={320}
					groupResizeBehavior="preserve-pixel-size"
					onResize={(size) => {
						const open = size.inPixels > RAIL_COLLAPSED_PX;
						setRailOpen(open);
						if (open) {
							writeRailWidth(size.inPixels);
						}
					}}
				>
					<aside
						data-collapsed={railOpen ? undefined : ""}
						className="group/rail flex h-full flex-col gap-2 overflow-hidden"
					>
						{railOpen && (
							<div className="flex h-9 shrink-0 items-center gap-2 px-3 font-medium text-sm">
								{brand}
							</div>
						)}
						<div className="flex min-h-0 flex-1 flex-col group-data-collapsed/rail:hidden">
							{rail}
						</div>
					</aside>
				</ResizablePanel>
				{/* The handle takes no width, so hiding the rail does not change the group's
				    width and rescale the saved layout; the body's padding is the gap. */}
				<ResizableHandle
					disabled={!railOpen}
					className={cn(
						"w-0 bg-transparent after:w-2 after:translate-x-0 after:start-0",
						!railOpen && "pointer-events-none",
					)}
				/>
				<ResizablePanel
					id="body"
					className={cn(
						"flex h-full min-h-0 flex-col gap-2 overflow-hidden",
						railOpen && "ps-2",
					)}
				>
					<PageHeaderSlotsProvider value={slots}>
						<header className="flex shrink-0 flex-col gap-0.5 px-1">
							<div className="flex min-h-10 items-center justify-between gap-2">
								<div className="flex min-w-0 items-center gap-1">
									{/* Borrows the rail's collapsed group so the brand shows its mark alone;
									    the details row's `ps-19.5` lines up with this mark plus the toggle. */}
									{!railOpen && (
										<div
											data-collapsed=""
											className="group/rail flex shrink-0 items-center px-2"
										>
											{brand}
										</div>
									)}
									<Button
										variant="ghost"
										size="icon"
										aria-label={railOpen ? "Hide sidebar" : "Show sidebar"}
										aria-expanded={railOpen}
										aria-keyshortcuts="Control+B Meta+B"
										className="aria-expanded:not-hover:bg-transparent"
										onClick={() => setRail(!railOpen)}
									>
										<SidebarSimpleIcon />
									</Button>
									{breadcrumbs}
								</div>
								<div className="flex shrink-0 items-center gap-3">
									<div ref={setPageActions} className="contents" />
									{actions}
								</div>
							</div>
							<div
								ref={setPageDetails}
								data-rail-collapsed={railOpen ? undefined : ""}
								className="flex flex-wrap items-center gap-x-2 gap-y-1 ps-10 pb-1 data-rail-collapsed:ps-19.5 empty:hidden [&>:empty]:hidden [&>:not(:empty)~:not(:empty)]:before:text-muted-foreground [&>:not(:empty)~:not(:empty)]:before:content-['·'] [&>*]:inline-flex [&>*]:items-center [&>*]:gap-2 [&>:has(input)]:w-full"
							/>
						</header>
						{banner}
						<main className="@container/main relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-content">
							{children}
						</main>
					</PageHeaderSlotsProvider>
				</ResizablePanel>
			</ResizablePanelGroup>
		</SidebarProvider>
	);
}
