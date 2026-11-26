import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { readDraftRecord } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveShortcut } from "@/features/drafts/use-save-shortcut";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { changeCount } from "@/features/drafts/utils";
import { CancelSolve } from "@/features/runs/cancel-solve";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolveDialog } from "@/features/runs/solve-dialog";
import { isInFlight, latestRunQueryOptions } from "@/features/runs/utils";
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
	const { data } = useQuery(latestRunQueryOptions(project, name));
	const run = data?.items[0];
	const [dialog, setDialog] = useState<"solve" | { cancel: string }>();
	const close = (open: boolean) => {
		if (!open) setDialog(undefined);
	};
	const drafted = changeCount(useDraftRecord(project, name)) > 0;
	const stale = useStaleDraft(project, name) !== undefined;
	const openSave = (solve: boolean) =>
		stale
			? useReapplyDraft.getState().open({ project, name })
			: useSaveVersion.getState().open({ project, name }, solve);
	useSaveShortcut(
		() => openSave(false),
		() => readDraftRecord(project, name) !== undefined,
	);
	return (
		<>
			{run && (
				<Link
					to="/projects/$project/networks/$name/solve"
					params={{ project, name }}
					className={buttonVariants({
						variant: "ghost",
						className: "rounded-full",
					})}
				>
					<RunStatusDot status={run.status} />
					<RunStatusLabel run={run} />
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
				<Button variant="outline" onClick={() => setDialog({ cancel: run.id })}>
					{t`Cancel solve`}
				</Button>
			) : (
				<Button onClick={() => setDialog("solve")}>
					<PlayIcon className="fill-current" />
					{t`Solve`}
				</Button>
			)}
			<SolveDialog
				open={dialog === "solve"}
				onOpenChange={close}
				project={project}
				name={name}
			/>
			{run && (
				<CancelSolve
					open={
						typeof dialog === "object" &&
						dialog.cancel === run.id &&
						isInFlight(run)
					}
					onOpenChange={close}
					run={run}
					project={project}
					name={name}
				/>
			)}
		</>
	);
}
