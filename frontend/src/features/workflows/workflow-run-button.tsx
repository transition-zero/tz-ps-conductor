import { useLingui } from "@lingui/react/macro";
import { useIsMutating } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useCallback } from "react";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowRunShortcut } from "@/features/workflows/use-workflow-run-shortcut";
import { WorkflowRunActions } from "@/features/workflows/workflow-run-actions";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, PlayIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** Run ▾: Save and run, with the other ways to run in its menu. */
export function WorkflowRunButton() {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const { start, isStarting } = useStartWorkflowRun();
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, workflow) }) > 0;
	const isDisabled = isStarting || isSaving;
	const run = useCallback(() => start({}), [start]);
	const canRun = useCallback(() => !isDisabled, [isDisabled]);
	useWorkflowRunShortcut(run, canRun);
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				disabled={isDisabled}
				onClick={run}
				className="rounded-e-none bg-clip-border"
			>
				<PlayIcon />
				{isStarting ? t`Starting…` : t`Run`}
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
