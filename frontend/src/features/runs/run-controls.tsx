import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useRef, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { writesNetwork } from "@/features/drafts/draft-lock";
import { readDraftRecord } from "@/features/drafts/store";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useSaveShortcut } from "@/features/drafts/use-save-shortcut";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolveDialog } from "@/features/runs/solve-dialog";
import { useCancelSolve } from "@/features/runs/use-cancel-solve";
import { useSolveGate } from "@/features/runs/use-solve-gate";
import {
	isInFlight,
	isPartlyConverged,
	liveOrLatest,
	recentRunsQueryOptions,
	runQueryOptions,
} from "@/features/runs/utils";
import { LogsSheet } from "@/features/solve/logs-sheet";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import { CustomSavePlay, PlayIcon, SaveIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type RunStatus = NonNullable<UsageEvents["panel_toggled"]["run_status"]>;
const LOG_STATUSES = new Set<string>(["running", "succeeded", "failed"]);

export function RunControls({
	project,
	name,
	quiet = false,
}: {
	project: string;
	name: string;
	// Full view's status, at the regular weight.
	quiet?: boolean;
}) {
	const { t } = useLingui();
	const { data } = useQuery(recentRunsQueryOptions(project, name));
	const run = liveOrLatest(data?.items);
	const [solving, setSolving] = useState(false);
	const [logsFor, setLogsFor] = useState<Run | null>(null);
	const listed = data?.items.find((each) => each.id === logsFor?.id);
	const read = useQuery({
		...runQueryOptions(logsFor?.id ?? ""),
		enabled: logsFor !== null && data !== undefined && listed === undefined,
	});
	const logsRun = listed ?? read.data ?? logsFor;
	const pill = useRef<HTMLElement | null>(null);
	const holdPill = (element: HTMLElement | null) => {
		pill.current = element;
	};
	const toggled = (shown: Run, open: boolean, fromPill = false) =>
		track("panel_toggled", {
			panel: "solve_log",
			open: open ? "yes" : "no",
			...(fromPill && { from: "status_pill" }),
			...(LOG_STATUSES.has(shown.status) && {
				run_status: shown.status as RunStatus,
			}),
		});
	const closeLogs = () => {
		if (logsRun) toggled(logsRun, false);
		setLogsFor(null);
		pill.current?.focus();
	};
	// Marks the Escape handled, so History's window-wide Escape-to-Back leaves it alone.
	useEffect(() => {
		if (logsFor === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			closeLogs();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	});
	const { drafted, stale, unsavable, openSave } = useSolveGate(project, name);
	const access = useDraftAccess();
	const writer = access === "writer";
	const reads = access === "reader";
	if (reads && solving) setSolving(false);
	useSaveShortcut(
		() => openSave(false),
		() => writer && writesNetwork(project, name),
		() => readDraftRecord(project, name) !== undefined,
	);
	return (
		<>
			{data &&
				(run && !isInFlight(run) ? (
					<Button
						ref={holdPill}
						variant="ghost"
						className={cn(
							"aria-pressed:bg-accent aria-pressed:text-foreground",
							quiet && "font-normal",
						)}
						aria-pressed={logsFor?.id === run.id}
						title={
							logsFor?.id === run.id
								? t`Hide the solver log`
								: t`Show the solver log`
						}
						onClick={() => {
							const open = logsFor?.id !== run.id;
							toggled(run, open, true);
							setLogsFor(open ? run : null);
						}}
					>
						<RunStatusDot status={run.status} partly={isPartlyConverged(run)} />
						<RunStatusLabel run={run} objective />
					</Button>
				) : (
					<Link
						ref={holdPill}
						to="/projects/$project/networks/$name/solve"
						params={{ project, name }}
						className={cn(
							buttonVariants({ variant: "ghost" }),
							quiet && "font-normal",
						)}
					>
						{run ? (
							<>
								<RunStatusDot status={run.status} />
								<RunStatusLabel run={run} objective />
							</>
						) : (
							<>
								<span
									aria-hidden
									className="size-2 shrink-0 rounded-full bg-foreground-faint"
								/>
								{t`Not run`}
							</>
						)}
					</Link>
				))}
			{stale || (drafted && !writer) ? null : drafted ? (
				<>
					<Tooltip>
						<TooltipTrigger
							render={
								<Button disabled={unsavable} onClick={() => openSave(false)} />
							}
						>
							<SaveIcon />
							{t`Save version`}
						</TooltipTrigger>
						<TooltipContent side="bottom">
							{t`Save version`}
							<Kbd>{ON_MAC ? t`⌘S` : t`Ctrl+S`}</Kbd>
						</TooltipContent>
					</Tooltip>
					<Button
						variant="outline"
						disabled={unsavable}
						onClick={() => openSave(true)}
					>
						<CustomSavePlay />
						{t`Save and solve`}
					</Button>
				</>
			) : isInFlight(run) ? (
				<Button
					variant="outline"
					disabled={!writer}
					onClick={() =>
						useCancelSolve.getState().open({ project, name, runId: run.id })
					}
				>
					{t`Cancel solve`}
				</Button>
			) : (
				<Button
					disabled={!writer}
					onClick={() => setSolving(true)}
					className="gap-2 pe-3"
				>
					<PlayIcon className="size-3.5 fill-current" />
					{t`Solve`}
				</Button>
			)}
			{logsRun && (
				<LogsSheet
					run={logsRun}
					project={project}
					name={name}
					onClose={closeLogs}
				/>
			)}
			<SolveDialog
				open={solving}
				onOpenChange={setSolving}
				project={project}
				name={name}
			/>
		</>
	);
}
