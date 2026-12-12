import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { useDragDropMonitor, useDraggable } from "@dnd-kit/react";
import { DRAG_DISTANCE } from "@/features/workflows/constants";
import type { Place } from "@/features/workflows/form";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";

// The pointer only: the menu and ⌥↑/⌥↓ move a node from the keyboard.
const NODE_SENSORS = [
	PointerSensor.configure({
		activationConstraints: [
			new PointerActivationConstraints.Distance({ value: DRAG_DISTANCE }),
		],
	}),
];

/** Makes a node draggable by its handle, and moves it to the gap it is dropped on. */
export function useWorkflowNodeDrag(id: string) {
	const actions = useWorkflowNodeActions(id);
	const { ref, handleRef, isDragSource } = useDraggable({
		id,
		sensors: NODE_SENSORS,
	});
	useDragDropMonitor({
		onDragEnd: ({ operation: { source, target }, canceled }) => {
			if (canceled || source?.id !== id) return;
			const place = (target?.data as { place?: Place } | undefined)?.place;
			if (place !== undefined) actions.moveTo(place);
		},
	});
	return { ref, handleRef, isDragging: isDragSource };
}
