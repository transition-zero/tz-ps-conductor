import { useDragDropMonitor } from "@dnd-kit/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { type Gap, moveToGap } from "@/features/workflows/form";
import { splitPath } from "@/features/workflows/run-keys";
import { findReadBreak } from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useWorkflowAnnouncer } from "@/features/workflows/use-workflow-announcer";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";

/**
 * Says aloud which node a drag picked up, whether its drop moved it or put it back, and
 * what a move key did.
 */
export function WorkflowDragAnnouncer() {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const said = useWorkflowAnnouncer((state) => state.said);
	const setSaid = useWorkflowAnnouncer((state) => state.say);
	useEffect(() => () => useWorkflowAnnouncer.getState().say(""), []);
	useDragDropMonitor({
		onDragStart: ({ operation: { source } }) => {
			if (source) setSaid(t`Picked up ${String(source.id)}.`);
		},
		onDragEnd: ({ operation: { source, target }, canceled }) => {
			if (!source) return;
			const id = splitPath(String(source.id)).id;
			const gap = (target?.data as { gap?: Gap } | undefined)?.gap;
			// The form as last rendered, which the drop's move starts from: the store may
			// already hold the moved form, in which the move would change nothing.
			const moved =
				canceled || gap === undefined || form === null
					? undefined
					: moveToGap(form, id, gap);
			const isMoved =
				form !== null &&
				moved !== undefined &&
				moved !== form &&
				findReadBreak(form, moved, steps) === undefined;
			setSaid(isMoved ? t`${id} was moved.` : t`${id} was put back.`);
		},
	});
	return (
		<div role="status" aria-live="polite" aria-atomic className="sr-only">
			{said}
		</div>
	);
}
