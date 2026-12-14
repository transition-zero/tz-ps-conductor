import { useLingui } from "@lingui/react/macro";
import { ON_MAC } from "@/features/drafts/constants";
import {
	findPathNode,
	hasOutput,
	isUse,
	splitPath,
} from "@/features/workflows/run-keys";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
import { useWorkflowNodeRun } from "@/features/workflows/use-workflow-node-run";
import { useWorkflowOutputShown } from "@/features/workflows/use-workflow-output-shown";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowRunTarget } from "@/features/workflows/use-workflow-run-target";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ArrowRightToLineIcon,
	EllipsisIcon,
	PlayIcon,
	TableIcon,
} from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * The hover toolbar of the use `path`: Run to here and Run from here, a step's Output,
 * then its ⋯ menu, which moves, duplicates and deletes it, makes a workflow's step or
 * frame a function and inlines a call, and which a viewed run leaves out.
 */
export function WorkflowNodeToolbar({
	path,
	className,
}: {
	path: string;
	className?: string;
}) {
	const { t } = useLingui();
	const { id } = splitPath(path);
	const actions = useWorkflowNodeActions(path);
	const { live, form, shown, drawsStatuses } = useWorkflowRunContext();
	const run = useWorkflowNodeRun(path);
	const isOutputShown = useWorkflowOutputShown(path);
	const showOutput = useWorkflowPasses((state) => state.showOutput);
	// A function's step in its own frame is no use, so it has no output.
	const kind =
		form === null || !isUse(form, path)
			? undefined
			: findPathNode(form, path)?.kind;
	const hasStepOutput = hasOutput(run?.node?.status, kind, run?.isStopped);
	const { start, isBusy } = useStartWorkflowRun();
	const target = useWorkflowRunTarget(path);
	const { key, from, isUnstored } = target;
	const keys = {
		up: ON_MAC ? t`⌥↑` : t`Alt+↑`,
		down: ON_MAC ? t`⌥↓` : t`Alt+↓`,
		duplicate: ON_MAC ? t`⌘D` : t`Ctrl+D`,
		remove: t`⌫`,
	};
	// A run viewed read-only still runs from its steps, but moves none.
	if (actions.isReadOnly && !drawsStatuses) return null;
	const shortcut = (key: string) => (
		<DropdownMenuShortcut className="tracking-normal">
			<Kbd>{key}</Kbd>
		</DropdownMenuShortcut>
	);
	return (
		<div
			data-slot="workflow-node-toolbar"
			className={cn(
				"flex h-8 items-center rounded-xl border bg-card p-0.5 shadow-menu",
				className,
			)}
		>
			{key !== undefined && live === undefined && (
				<>
					<Button
						variant="ghost"
						size="xs"
						disabled={isBusy}
						onClick={() => start({ upTo: key })}
					>
						<PlayIcon />
						{t`Run to here`}
					</Button>
					<Tooltip disabled={!isUnstored}>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="xs"
									disabled={isBusy || from === undefined}
									focusableWhenDisabled={isUnstored}
									className="aria-disabled:opacity-50"
									onClick={() => {
										if (from !== undefined) start({ from });
									}}
								/>
							}
						>
							<ArrowRightToLineIcon />
							{t`Run from here`}
						</TooltipTrigger>
						<TooltipContent>{t`This run was not made from a saved version, so it cannot be run from.`}</TooltipContent>
					</Tooltip>
				</>
			)}
			{shown !== undefined && (kind === "step" || kind === "call") && (
				<Tooltip disabled={hasStepOutput}>
					<TooltipTrigger
						render={
							<Button
								variant="ghost"
								size="xs"
								aria-pressed={hasStepOutput && isOutputShown}
								disabled={!hasStepOutput}
								// A native disabled button takes no pointer or focus, so its tooltip
								// could not show.
								focusableWhenDisabled
								className="aria-disabled:opacity-50"
								onClick={() => showOutput(path, !isOutputShown)}
							/>
						}
					>
						<TableIcon />
						{t`Output`}
					</TooltipTrigger>
					<TooltipContent>{t`No output in this run`}</TooltipContent>
				</Tooltip>
			)}
			{!actions.isReadOnly && (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={t`More for ${id}`}
							/>
						}
					>
						<EllipsisIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="w-52">
						<DropdownMenuItem
							disabled={!actions.canMoveUp}
							onClick={actions.moveUp}
						>
							{t`Move up`}
							{shortcut(keys.up)}
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!actions.canMoveDown}
							onClick={actions.moveDown}
						>
							{t`Move down`}
							{shortcut(keys.down)}
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!actions.hasCatalog}
							onClick={actions.duplicate}
						>
							{t`Duplicate`}
							{shortcut(keys.duplicate)}
						</DropdownMenuItem>
						<DropdownMenuItem onClick={actions.addAfter}>
							{t`Add a step after`}
						</DropdownMenuItem>
						<WorkflowNodeToolbarMakeFunction actions={actions} />
						{actions.canInline && (
							<DropdownMenuItem
								disabled={!actions.hasCatalog}
								onClick={actions.inline}
							>
								{actions.isInFunction
									? t`Inline this call`
									: t`Inline this use`}
							</DropdownMenuItem>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem
							variant="destructive"
							disabled={!actions.hasCatalog}
							onClick={actions.remove}
						>
							{t`Delete`}
							{shortcut(keys.remove)}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
}

// Rendered only while the menu is open, so only an open menu works out whether the node
// can become a function.
function WorkflowNodeToolbarMakeFunction({
	actions,
}: {
	actions: ReturnType<typeof useWorkflowNodeActions>;
}) {
	const { t } = useLingui();
	if (!actions.canMakeFunction()) return null;
	return (
		<DropdownMenuItem
			disabled={!actions.hasCatalog}
			onClick={actions.makeFunction}
		>
			{t`Make a function`}
		</DropdownMenuItem>
	);
}
