import { useDragDropMonitor } from "@dnd-kit/react";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

/** Says aloud which node a drag picked up, and whether it was moved or put back. */
export function WorkflowDragAnnouncer() {
	const { t } = useLingui();
	const [said, setSaid] = useState("");
	useDragDropMonitor({
		onDragStart: ({ operation: { source } }) => {
			if (source) setSaid(t`Picked up ${String(source.id)}.`);
		},
		onDragEnd: ({ operation: { source }, canceled }) => {
			if (!source) return;
			const id = String(source.id);
			setSaid(canceled ? t`${id} was put back.` : t`${id} was moved.`);
		},
	});
	return (
		<div role="status" aria-live="polite" aria-atomic className="sr-only">
			{said}
		</div>
	);
}
