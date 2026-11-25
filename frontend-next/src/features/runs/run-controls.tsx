import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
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
	const [logsFor, setLogsFor] = useState<string | null>(null);
	const logsRun = data?.items.find((each) => each.id === logsFor);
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
						aria-pressed={logsFor === run.id}
						title={
							logsFor === run.id
								? t`Hide the solver log`
								: t`Show the solver log`
						}
						onClick={() => setLogsFor(logsFor === run.id ? null : run.id)}
						onKeyDown={(event) => {
							if (logsFor === run.id) closeOnEscape(event, closeLogs);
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
