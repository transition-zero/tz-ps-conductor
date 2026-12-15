import { OverflowTooltip } from "@/components/overflow-tooltip";
import { cn } from "@/lib/utils";

/**
 * The fixed-width column left of a block's rail, where each node's id sits so the ids
 * line up. Without an `id` it holds the column's width for a row with no node. The
 * node's treeitem already names the id, so the column is hidden from the tree.
 */
export function WorkflowNodeIdGutter({
	id,
	className,
}: {
	id?: string;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			data-slot="node-id"
			className={cn(
				"flex w-24 shrink-0 items-center justify-end pe-2",
				className,
			)}
		>
			{id !== undefined && (
				<OverflowTooltip
					text={id}
					render={
						<span className="min-w-0 truncate font-mono text-2xs text-foreground-faint" />
					}
				/>
			)}
		</span>
	);
}
