import { useLingui } from "@lingui/react/macro";
import type { ColumnBlock } from "@/features/workflows/layout";
import { WorkflowAddGap } from "@/features/workflows/workflow-add-gap";
import { WorkflowFrame } from "@/features/workflows/workflow-frame";
import { WorkflowStepPill } from "@/features/workflows/workflow-step-pill";

/** One block's nodes on the rail, each joined to the one above it, with a place to add a step between and after them. */
export function WorkflowBlock({ block }: { block: ColumnBlock }) {
	const { t } = useLingui();
	const { ref, items } = block;
	const owner = ref.owner;
	let endLabel: string;
	if (owner === null) endLabel = t`Add a step at the end`;
	else if (ref.branch === "then")
		endLabel = t`Add a step at the end of ${owner}'s Then`;
	else if (ref.branch === "otherwise")
		endLabel = t`Add a step at the end of ${owner}'s Otherwise`;
	else endLabel = t`Add a step at the end of ${owner}`;
	return (
		<div className="flex w-full flex-col items-start">
			{items.map((item, index) => {
				const above = items[index - 1];
				return (
					<div key={item.id} className="flex w-full flex-col items-start">
						<WorkflowAddGap
							place={{ block: ref, index }}
							after={above?.id ?? null}
							label={
								above === undefined
									? undefined
									: t`Add a step after ${above.id}`
							}
							isEnd={false}
						/>
						{item.kind === "step" ? (
							<WorkflowStepPill item={item} />
						) : (
							<WorkflowFrame item={item} />
						)}
					</div>
				);
			})}
			<WorkflowAddGap
				place={{ block: ref, index: items.length }}
				after={items.at(-1)?.id ?? null}
				label={endLabel}
				isEnd
				isTabStop={items.length === 0}
			/>
		</div>
	);
}
