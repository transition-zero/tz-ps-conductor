import { useDragOperation, useDroppable } from "@dnd-kit/react";
import { type ReactNode, useContext, useRef, useState } from "react";
import { listOwners, type Place } from "@/features/workflows/form";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { WorkflowStepPicker } from "@/features/workflows/workflow-step-picker";
import { cn } from "@/lib/utils";
import { PlusIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/**
 * A place on a block's rail where a step may be added: between two nodes a (+) shown on
 * hover and focus, at a block's end a dashed one always shown. A dragged node drops here,
 * unless the place is inside it.
 */
export function WorkflowAddGap({
	place,
	label,
	isEnd,
	children,
}: {
	place: Place;
	label: string;
	isEnd: boolean;
	children?: ReactNode;
}) {
	const stop = useContext(WorkflowTreeStop);
	const [open, setOpen] = useState(false);
	const added = useRef<string | undefined>(undefined);
	const { form } = useWorkflowEditing();
	const dragged = useDragOperation().source?.id;
	const owner = place.block.owner;
	const isInsideDragged =
		dragged !== undefined &&
		owner !== null &&
		form !== null &&
		(owner === dragged || listOwners(form, owner).includes(String(dragged)));
	const { ref, isDropTarget } = useDroppable({
		id: JSON.stringify(place),
		data: { place },
		disabled: isInsideDragged,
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
			<Popover
				open={open}
				onOpenChange={(next) => {
					if (next) added.current = undefined;
					setOpen(next);
				}}
			>
				<PopoverTrigger
					aria-label={label}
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
					finalFocus={() => added.current === undefined}
				>
					<WorkflowStepPicker
						place={place}
						onDone={(id) => {
							added.current = id;
							setOpen(false);
							stop.focus(id);
						}}
					/>
				</PopoverContent>
			</Popover>
			{children}
		</div>
	);
}
