import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { useDragDropMonitor, useDraggable } from "@dnd-kit/react";
import { DRAG_DISTANCE } from "@/features/workflows/constants";
import type { Gap } from "@/features/workflows/form";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";

// The pointer only: the menu and ⌥↑/⌥↓ move a node from the keyboard. A press on a
// control inside the handle, such as a value's chip or the fold chevron, never drags.
const NODE_SENSORS = [
	PointerSensor.configure({
		activationConstraints: [
			new PointerActivationConstraints.Distance({ value: DRAG_DISTANCE }),
		],
		preventActivation: (event, source) => {
			const handle = source.handle ?? source.element;
			const control =
				event.target instanceof Element
					? event.target.closest("button, input, textarea, [role=combobox]")
					: null;
			return (
				handle == null ||
				!(event.target instanceof Node) ||
				!handle.contains(event.target) ||
				(control !== null && control !== handle && handle.contains(control))
			);
		},
	}),
];

/** Makes a node draggable by its handle, and moves it to the gap it is dropped on. */
export function useWorkflowNodeDrag(id: string) {
	const actions = useWorkflowNodeActions(id);
	const { ref, handleRef, isDragSource } = useDraggable({
		id,
		sensors: NODE_SENSORS,
		disabled: actions.isReadOnly,
	});
	useDragDropMonitor({
		onDragEnd: ({ operation: { source, target }, canceled }) => {
			if (canceled || source?.id !== id) return;
			const gap = (target?.data as { gap?: Gap } | undefined)?.gap;
			if (gap !== undefined) actions.moveTo(gap);
		},
	});
	return { ref, handleRef, isDragging: isDragSource };
}
