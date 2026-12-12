import type { ColumnItem } from "@/features/workflows/layout";
import { WorkflowFrame } from "@/features/workflows/workflow-frame";
import { WorkflowStepPill } from "@/features/workflows/workflow-step-pill";

export function WorkflowBlockRail() {
	return <span aria-hidden className="ms-4 block h-4 w-0.5 bg-brand/40" />;
}

/** One block's nodes on the rail, each joined to the one above it. */
export function WorkflowBlock({ items }: { items: readonly ColumnItem[] }) {
	return (
		<div className="flex w-full flex-col items-start">
			{items.map((item) => (
				<div key={item.id} className="flex w-full flex-col items-start">
					<WorkflowBlockRail />
					{item.kind === "step" ? (
						<WorkflowStepPill item={item} />
					) : (
						<WorkflowFrame item={item} />
					)}
				</div>
			))}
		</div>
	);
}
