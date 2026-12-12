import { useLingui } from "@lingui/react/macro";
import { ON_MAC } from "@/features/drafts/constants";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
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
import { ArrowRightToLineIcon, EllipsisIcon, PlayIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";

/**
 * A node's hover toolbar: Run to here and Run from here, then its ⋯ menu, which moves,
 * duplicates and deletes it.
 */
export function WorkflowNodeToolbar({
	id,
	className,
}: {
	id: string;
	className?: string;
}) {
	const { t } = useLingui();
	const actions = useWorkflowNodeActions(id);
	const { isLive } = useWorkflowRunContext();
	const { start, isStarting } = useStartWorkflowRun();
	const target = useWorkflowRunTarget(id);
	const { key, from } = target;
	const keys = {
		up: ON_MAC ? t`⌥↑` : t`Alt+↑`,
		down: ON_MAC ? t`⌥↓` : t`Alt+↓`,
		duplicate: ON_MAC ? t`⌘D` : t`Ctrl+D`,
		remove: t`⌫`,
	};
	if (actions.isReadOnly) return null;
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
			{key !== undefined && !isLive && (
				<>
					<Button
						variant="ghost"
						size="xs"
						disabled={isStarting}
						onClick={() => start({ upTo: key })}
					>
						<PlayIcon />
						{t`Run to here`}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						disabled={isStarting || from === undefined}
						onClick={() => {
							if (from !== undefined) start({ from });
						}}
					>
						<ArrowRightToLineIcon />
						{t`Run from here`}
					</Button>
				</>
			)}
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
		</div>
	);
}
