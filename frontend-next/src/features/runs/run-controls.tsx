import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { readDraftRecord } from "@/features/drafts/store";
import { useSaveShortcut } from "@/features/drafts/use-save-shortcut";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolveDialog } from "@/features/runs/solve-dialog";
import { useCancelSolve } from "@/features/runs/use-cancel-solve";
import { useLandingToast } from "@/features/runs/use-landing-toast";
import { useSolveGate } from "@/features/runs/use-solve-gate";
import {
	isInFlight,
	isPartlyConverged,
	liveOrLatest,
	recentRunsQueryOptions,
} from "@/features/runs/utils";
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
	useLandingToast(project, name, data?.items);
	const [solving, setSolving] = useState(false);
	const { drafted, stale, openSave } = useSolveGate(project, name);
	useSaveShortcut(
		() => openSave(false),
		() => readDraftRecord(project, name) !== undefined,
	);
	return (
		<>
			{data && (
				<Link
					to="/projects/$project/networks/$name/solve"
					params={{ project, name }}
					className={buttonVariants({
						variant: "ghost",
						className: "rounded-full",
					})}
				>
					{run ? (
						<>
							<RunStatusDot
								status={run.status}
								partly={isPartlyConverged(run)}
							/>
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
			)}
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
			<SolveDialog
				open={solving}
				onOpenChange={setSolving}
				project={project}
				name={name}
			/>
		</>
	);
}
