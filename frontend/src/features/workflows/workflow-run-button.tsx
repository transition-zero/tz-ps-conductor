import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { labelOfKey } from "@/features/workflows/run-keys";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowRunShortcut } from "@/features/workflows/use-workflow-run-shortcut";
import { WorkflowRunActions } from "@/features/workflows/workflow-run-actions";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ArrowRightToLineIcon, ChevronDownIcon, PlayIcon } from "@/ui/icons";

/**
 * Run ▾: Save and run, with the other ways to run in its menu. Given `runFrom`, its first
 * part runs from that step instead; ⌘↵ stays Save and run.
 */
export function WorkflowRunButton({
	runFrom,
}: {
	runFrom?: { id: string; from: { runId: string; stepKey: string } };
}) {
	const { t } = useLingui();
	const { start, isStarting, isBusy: isDisabled } = useStartWorkflowRun();
	const run = useCallback(() => start({}), [start]);
	const step = runFrom === undefined ? undefined : labelOfKey(runFrom.id);
	const canRun = useCallback(() => !isDisabled, [isDisabled]);
	useWorkflowRunShortcut(run, canRun);
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				disabled={isDisabled}
				onClick={
					runFrom === undefined ? run : () => start({ from: runFrom.from })
				}
				className="rounded-e-none bg-clip-border"
			>
				{runFrom === undefined ? <PlayIcon /> : <ArrowRightToLineIcon />}
				{isStarting
					? t`Starting…`
					: runFrom === undefined
						? t`Run`
						: t`Run from ${step}`}
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={isDisabled}
					render={
						<Button
							size="icon"
							aria-label={t`More ways to run`}
							className="w-8 rounded-s-none border-s-primary-foreground/25 bg-clip-border"
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto min-w-80">
					<WorkflowRunActions as="menu" />
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
