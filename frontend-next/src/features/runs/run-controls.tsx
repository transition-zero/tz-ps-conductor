import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { type KeyboardEvent, useRef, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { readDraftRecord } from "@/features/drafts/store";
import { useSaveShortcut } from "@/features/drafts/use-save-shortcut";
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
import { closeOnEscape } from "@/features/solve/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ChevronDownIcon,
	CustomSavePlay,
	PlayIcon,
	SaveIcon,
} from "@/ui/icons";

export function RunControls({
	project,
	name,
}: {
	project: string;
	name: string;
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
	const closeOnPillEscape = (event: KeyboardEvent<HTMLElement>) => {
		if (logsFor !== null) closeOnEscape(event, closeLogs);
	};
	const pill = useRef<HTMLElement | null>(null);
	const holdPill = (element: HTMLElement | null) => {
		pill.current = element;
	};
	const closeLogs = () => {
		setLogsFor(null);
		pill.current?.focus();
	};
	const { drafted, stale, openSave } = useSolveGate(project, name);
	useSaveShortcut(
		() => openSave(false),
		() => readDraftRecord(project, name) !== undefined,
	);
	return (
		<>
			{data &&
				(run && !isInFlight(run) ? (
					<Button
						ref={holdPill}
						variant="ghost"
						className="rounded-full aria-pressed:bg-accent aria-pressed:text-foreground"
						aria-pressed={logsFor?.id === run.id}
						title={
							logsFor?.id === run.id
								? t`Hide the solver log`
								: t`Show the solver log`
						}
						onClick={() => setLogsFor(logsFor?.id === run.id ? null : run)}
						onKeyDown={closeOnPillEscape}
					>
						<RunStatusDot status={run.status} partly={isPartlyConverged(run)} />
						<RunStatusLabel run={run} objective />
					</Button>
				) : (
					<Link
						ref={holdPill}
						onKeyDown={closeOnPillEscape}
						to="/projects/$project/networks/$name/solve"
						params={{ project, name }}
						className={buttonVariants({
							variant: "ghost",
							className: "rounded-full",
						})}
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
			{stale ? null : drafted ? (
				<span className="inline-flex shrink-0 items-stretch">
					<Button onClick={() => openSave(true)} className="rounded-e-none">
						<CustomSavePlay />
						{t`Save and solve`}
					</Button>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									size="icon"
									aria-label={t`More ways to save`}
									className="rounded-s-none border-s-primary-foreground/25"
								/>
							}
						>
							<ChevronDownIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-70">
							<DropdownMenuItem onClick={() => openSave(false)}>
								<SaveIcon />
								{t`Save version…`}
								<DropdownMenuShortcut>
									{ON_MAC ? t`⌘S` : t`Ctrl+S`}
								</DropdownMenuShortcut>
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => openSave(true)}>
								<CustomSavePlay />
								{t`Save and solve…`}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</span>
			) : isInFlight(run) ? (
				<Button
					variant="outline"
					onClick={() =>
						useCancelSolve.getState().open({ project, name, runId: run.id })
					}
				>
					{t`Cancel solve`}
				</Button>
			) : (
				<Button onClick={() => setSolving(true)}>
					<PlayIcon className="fill-current" />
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
