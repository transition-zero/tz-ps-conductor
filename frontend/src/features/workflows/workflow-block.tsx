import type { ColumnItem } from "@/features/workflows/layout";
import { WorkflowFrame } from "@/features/workflows/workflow-frame";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
import { WorkflowStepPill } from "@/features/workflows/workflow-step-pill";

function WorkflowBlockRail() {
	return (
		<div className="flex">
			<WorkflowNodeIdGutter />
			<span aria-hidden className="ms-4 block h-4 w-0.5 bg-brand/40" />
		</div>
	);
}

/** One block's nodes on the rail, each joined to the one above it, its id in the gutter. */
export function WorkflowBlock({ items }: { items: readonly ColumnItem[] }) {
	return (
		<div className="flex w-full flex-col items-start">
			{items.map((item) => (
				<div key={item.id} className="flex w-full flex-col items-start">
					<WorkflowBlockRail />
					<div className="flex w-full min-w-0 items-start">
						{item.kind === "step" ? (
							<>
								<WorkflowNodeIdGutter id={item.id} className="h-8.5" />
								<WorkflowStepPill item={item} />
							</>
						) : (
							<>
								<WorkflowNodeIdGutter id={item.id} className="mt-2.25 h-7" />
								<WorkflowFrame item={item} />
							</>
						)}
					</div>
				</div>
			))}
		</div>
	);
}
