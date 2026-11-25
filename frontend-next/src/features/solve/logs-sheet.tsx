import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useRef, useState } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolverLog } from "@/features/solve/solver-log";
import { useLogsSheetHeight } from "@/features/solve/use-logs-sheet-height";
import { Badge } from "@/ui/badge";
import { buttonVariants } from "@/ui/button";
import { ArrowRightIcon, XIcon } from "@/ui/icons";

const MIN_PX = 200;
// The gap kept above the sheet, so the tab row stays in reach.
const TOP_GAP_PX = 80;
const KEY_STEP_PX = 24;

const clampHeight = (px: number, viewport: number) =>
	Math.round(Math.min(viewport - TOP_GAP_PX, Math.max(MIN_PX, px)));

function useViewportHeight() {
	const [height, setHeight] = useState(window.innerHeight);
	useEffect(() => {
		const read = () => setHeight(window.innerHeight);
		window.addEventListener("resize", read);
		return () => window.removeEventListener("resize", read);
	}, []);
	return height;
}

function LogsSheetResizeEdge({
	height,
	viewport,
}: {
	height: number;
	viewport: number;
}) {
	const { t } = useLingui();
	const drag = useRef<{ y: number; from: number } | null>(null);
	const resize = (px: number | null) =>
		useLogsSheetHeight.setState({
			height: px === null ? null : clampHeight(px, viewport),
		});
	return (
		<hr
			aria-orientation="horizontal"
			aria-label={t`Resize the solver log`}
			aria-valuenow={height}
			aria-valuemin={MIN_PX}
			aria-valuemax={viewport - TOP_GAP_PX}
			tabIndex={0}
			title={t`Drag to resize, double-click to reset`}
			onPointerDown={(event) => {
				event.preventDefault();
				event.currentTarget.setPointerCapture(event.pointerId);
				drag.current = { y: event.clientY, from: height };
			}}
			onPointerMove={(event) => {
				if (drag.current === null) return;
				resize(drag.current.from + drag.current.y - event.clientY);
			}}
			onLostPointerCapture={() => {
				drag.current = null;
			}}
			onDoubleClick={() => resize(null)}
			onKeyDown={(event) => {
				if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
				event.preventDefault();
				resize(height + (event.key === "ArrowUp" ? KEY_STEP_PX : -KEY_STEP_PX));
			}}
			className="absolute inset-x-0 -top-1.5 z-10 m-0 h-3 cursor-ns-resize touch-none border-0 outline-none after:absolute after:start-1/2 after:top-1/2 after:h-1 after:w-10 after:-translate-1/2 after:rounded-full after:bg-border-strong after:opacity-0 after:transition-opacity hover:after:opacity-100 focus-visible:after:opacity-100"
		/>
	);
}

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
	const viewport = useViewportHeight();
	const stored = useLogsSheetHeight((state) => state.height);
	const height = clampHeight(stored ?? viewport / 2, viewport);
	const solved = run.network?.version_id;
	const number = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, solved ?? ""),
		enabled: solved != null,
	}).data?.version_number;

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", close);
		return () => window.removeEventListener("keydown", close);
	}, [onClose]);

	return (
		<section
			aria-label={t`Solver logs`}
			style={{ height }}
			className="fixed inset-x-0 bottom-0 z-40 flex animate-in flex-col rounded-t-xl border-t border-border-strong bg-card text-card-foreground shadow-float duration-200 slide-in-from-bottom motion-reduce:animate-none"
		>
			<LogsSheetResizeEdge height={height} viewport={viewport} />
			<header className="flex h-11 shrink-0 items-center gap-2.5 border-b ps-5 pe-3">
				<h2 className="shrink-0 text-sm font-medium">{t`Solver logs`}</h2>
				<span className="truncate text-sm text-muted-foreground">{name}</span>
				{number !== undefined && (
					<span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground-secondary tabular-nums">
						{t`v${i18n.number(number)}`}
					</span>
				)}
				<Badge variant={run.status === "failed" ? "destructive" : "secondary"}>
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
						onClick={onClose}
						className={buttonVariants({ variant: "link", className: "me-1" })}
					>
						{t`Solve settings`}
						<ArrowRightIcon aria-hidden data-icon="inline-end" />
					</Link>
				}
			/>
		</section>
	);
}
