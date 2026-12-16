import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { TooltipButton } from "@/components/tooltip-button";
import { trackSettled } from "@/features/product-tips/track-settled";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolverLog } from "@/features/solve/solver-log";
import { useLogsSheetHeight } from "@/features/solve/use-logs-sheet-height";
import { Badge } from "@/ui/badge";
import { buttonVariants } from "@/ui/button";
import { ArrowRightIcon, XIcon } from "@/ui/icons";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";

const MIN_PX = 200;
// The gap kept above the sheet, so the tab row stays in reach.
const TOP_GAP_PX = 80;
const DEFAULT_SIZE = "50%";

export function LogsSheet({
	run,
	project,
	name,
	onClose,
}: {
	run: Run;
	project: string;
	name: string;
	onClose: () => void;
}) {
	const { t, i18n } = useLingui();
	const stored = useLogsSheetHeight((state) => state.height);
	const gap = useRef<PanelImperativeHandle | null>(null);
	const panel = useRef<PanelImperativeHandle | null>(null);
	// The library carries a size it had to clamp in a short window forward as the new
	// size, so each window resize asks again for the height the sheet is meant to have.
	useEffect(() => {
		const fit = () => panel.current?.resize(stored ?? DEFAULT_SIZE);
		window.addEventListener("resize", fit);
		return () => window.removeEventListener("resize", fit);
	}, [stored]);
	const solved = run.network?.version_id;
	const number = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, solved ?? ""),
		enabled: solved != null,
	}).data?.version_number;

	return (
		// A full-window group whose top panel lets clicks through, so the sheet floats over
		// the page rather than taking space from it.
		<ResizablePanelGroup
			orientation="vertical"
			className="pointer-events-none fixed inset-0 z-40"
			// The panels' sizes are read before React commits the new layout, so the height
			// is worked out from the layout the callback is given.
			onLayoutChanged={(layout, meta) => {
				const share = layout["logs-sheet"];
				const above = gap.current?.getSize().inPixels;
				const sheet = panel.current?.getSize().inPixels;
				if (
					!meta.isUserInteraction ||
					share === undefined ||
					above === undefined ||
					sheet === undefined
				)
					return;
				useLogsSheetHeight.setState({
					height: Math.round((share / 100) * (above + sheet)),
				});
				trackSettled("panel_resized", { panel: "solve_log", reset: "no" });
			}}
		>
			<ResizablePanel id="logs-gap" panelRef={gap} minSize={TOP_GAP_PX} />
			{/* The strip matches the library's resize target, 10 px or 20 px for touch, so the
			    clicks and double-clicks there reach the handle rather than the page. */}
			<ResizableHandle
				withHandle
				aria-label={t`Resize the solver log`}
				title={t`Drag to resize · double-click to reset`}
				disableDoubleClick
				onDoubleClick={() => {
					panel.current?.resize(DEFAULT_SIZE);
					useLogsSheetHeight.setState({ height: null });
					trackSettled("panel_resized", { panel: "solve_log", reset: "yes" });
				}}
				className="pointer-events-auto z-10 bg-transparent aria-[orientation=horizontal]:after:h-2.5 pointer-coarse:aria-[orientation=horizontal]:after:h-5"
			/>
			<ResizablePanel
				id="logs-sheet"
				panelRef={panel}
				defaultSize={stored ?? DEFAULT_SIZE}
				minSize={MIN_PX}
				groupResizeBehavior={
					stored === null ? "preserve-relative-size" : "preserve-pixel-size"
				}
				className="pointer-events-auto flex"
				// The library's inline overflow: auto would clip the sheet's shadow and its
				// slide-in.
				style={{ overflow: "visible" }}
			>
				<section
					data-solver-log
					aria-label={t`Solver logs`}
					className="flex min-w-0 flex-1 animate-in flex-col rounded-t-xl border-t border-border-strong bg-card text-card-foreground shadow-float duration-200 slide-in-from-bottom motion-reduce:animate-none"
				>
					<header className="flex h-11 shrink-0 items-center gap-2.5 border-b ps-5 pe-3">
						<h2 className="shrink-0 text-sm font-medium">{t`Solver logs`}</h2>
						<span className="truncate text-sm text-muted-foreground">
							{name}
						</span>
						{number !== undefined && (
							<span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground-secondary tabular-nums">
								{t`v${i18n.number(number)}`}
							</span>
						)}
						<Badge
							variant={run.status === "failed" ? "destructive" : "secondary"}
						>
							<RunStatusLabel run={run} />
						</Badge>
						<TooltipButton
							label={t`Close the solver logs`}
							variant="ghost"
							size="icon"
							className="ms-auto"
							onClick={onClose}
						>
							<XIcon />
						</TooltipButton>
					</header>
					<SolverLog
						key={run.id}
						run={run}
						variant="sheet"
						actions={
							<Link
								to="/projects/$project/networks/$name/solve"
								params={{ project, name }}
								search={{ run: run.id }}
								onClick={onClose}
								className={buttonVariants({
									variant: "link",
									className: "me-1",
								})}
							>
								{t`Solve settings`}
								<ArrowRightIcon aria-hidden data-icon="inline-end" />
							</Link>
						}
					/>
				</section>
			</ResizablePanel>
		</ResizablePanelGroup>
	);
}
