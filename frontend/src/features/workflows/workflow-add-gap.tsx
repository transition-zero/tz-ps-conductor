import { useDragOperation, useDroppable } from "@dnd-kit/react";
import { type ReactNode, useContext, useEffect, useRef } from "react";
import { functionOf, type Gap, listOwners } from "@/features/workflows/form";
import { joinPath, splitPath } from "@/features/workflows/run-keys";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	gapKey,
	useWorkflowPicker,
} from "@/features/workflows/use-workflow-picker";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { WorkflowStepPicker } from "@/features/workflows/workflow-step-picker";
import { cn } from "@/lib/utils";
import { PlusIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

type CollisionDetector = NonNullable<
	Parameters<typeof useDroppable>[0]["collisionDetector"]
>;

// Only the gap under the pointer takes a drop. dnd-kit's default falls back to the gap
// the dragged node's shape overlaps most, which drops a frame held over its own body,
// whose gaps take no drop, on a gap outside it.
const underPointer: CollisionDetector = ({ dragOperation, droppable }) => {
	const pointer = dragOperation.position.current;
	// CollisionType.PointerIntersection and CollisionPriority.High, from a package this
	// workspace does not depend on.
	return droppable.shape?.containsPoint(pointer)
		? { id: droppable.id, value: 1, type: 2, priority: 3 }
		: null;
};

/**
 * A place on a block's rail where a step may be added: between two nodes a (+) shown on
 * hover and focus, at a block's end a dashed one always shown, and with no `label` none.
 * A dragged node drops here, after the node `gap.after` or first in the block, unless
 * the place is inside it or across a function's edge. Inside the tree a (+) is no tab
 * stop, since a node's menu adds after it; `isTabStop` keeps one where no node is there
 * to. `prefix` is the path of the calls around the gap's block.
 */
export function WorkflowAddGap({
	gap,
	prefix = "",
	label,
	isEnd,
	isTabStop = false,
	children,
}: {
	gap: Gap;
	prefix?: string;
	label?: string;
	isEnd: boolean;
	isTabStop?: boolean;
	children?: ReactNode;
}) {
	const stop = useContext(WorkflowTreeStop);
	const key = gapKey(gap, prefix);
	const open = useWorkflowPicker((state) => state.openAt === key);
	const setOpen = (next: boolean) =>
		useWorkflowPicker.getState().setOpenAt(next ? key : undefined);
	useEffect(
		() => () => {
			if (useWorkflowPicker.getState().openAt === key)
				useWorkflowPicker.getState().setOpenAt(undefined);
		},
		[key],
	);
	const added = useRef<string | undefined>(undefined);
	// A node's menu opens the picker through the store, past onOpenChange.
	useEffect(() => {
		if (open) added.current = undefined;
	}, [open]);
	const { form, isReadOnly } = useWorkflowEditing();
	useEffect(() => {
		if (isReadOnly && useWorkflowPicker.getState().openAt === key)
			useWorkflowPicker.getState().setOpenAt(undefined);
	}, [isReadOnly, key]);
	const draggedPath = useDragOperation().source?.id;
	const dragged =
		draggedPath === undefined ? undefined : splitPath(String(draggedPath)).id;
	const owner = gap.block.owner;
	const isInsideDragged =
		dragged !== undefined &&
		owner !== null &&
		form !== null &&
		(owner === dragged || listOwners(form, owner).includes(dragged));
	const isAcrossFunction =
		dragged !== undefined &&
		form !== null &&
		functionOf(form, dragged) !== gap.block.function;
	const { ref, isDropTarget } = useDroppable({
		id: key,
		data: { gap },
		disabled: isInsideDragged || isAcrossFunction || isReadOnly,
		collisionDetector: underPointer,
	});
	return (
		<div
			ref={ref}
			data-slot="workflow-add-gap"
			className={cn(
				"group/gap relative flex w-full items-center",
				isEnd ? "h-8" : "h-4",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"absolute start-4 top-0 w-0.5 bg-brand/40",
					isEnd ? "h-2" : "h-full",
				)}
			/>
			{isDropTarget && (
				<span
					aria-hidden
					className={cn(
						"absolute start-3 z-20 h-1.5 w-56 -translate-y-1/2 rounded-full bg-brand",
						isEnd ? "top-4.5" : "top-1/2",
					)}
				/>
			)}
			{label !== undefined && !isReadOnly && (
				<Popover
					open={open}
					onOpenChange={(next) => {
						setOpen(next);
						const back = gap.after ?? gap.block.owner;
						if (
							!next &&
							added.current === undefined &&
							!isTabStop &&
							back !== null
						)
							stop.focus(joinPath(prefix, back));
					}}
				>
					<PopoverTrigger
						aria-label={label}
						tabIndex={isTabStop ? undefined : -1}
						className={cn(
							"absolute start-1.75 z-10 grid size-5 cursor-pointer place-items-center rounded-full border bg-card text-brand outline-none transition-opacity hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand-soft",
							isEnd
								? "top-2 border-dashed border-border-strong text-foreground-secondary"
								: "top-1/2 -translate-y-1/2 border-brand opacity-0 group-hover/gap:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
						)}
					>
						<PlusIcon className="size-3" strokeWidth={2.25} />
					</PopoverTrigger>
					<PopoverContent
						align="start"
						className="w-180 gap-0 p-0"
						finalFocus={() => added.current === undefined && isTabStop}
					>
						<WorkflowStepPicker
							gap={gap}
							prefix={prefix}
							onDone={(id) => {
								added.current = id;
								setOpen(false);
								if (id !== undefined) stop.focus(joinPath(prefix, id));
							}}
						/>
					</PopoverContent>
				</Popover>
			)}
			{children}
		</div>
	);
}
