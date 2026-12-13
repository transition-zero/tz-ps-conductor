import { useLingui } from "@lingui/react/macro";
import type { ColumnBlock } from "@/features/workflows/layout";
import { gapKey } from "@/features/workflows/use-workflow-picker";
import { WorkflowAddGap } from "@/features/workflows/workflow-add-gap";
import { WorkflowCall } from "@/features/workflows/workflow-call";
import { WorkflowFrame } from "@/features/workflows/workflow-frame";
import { WorkflowStepOutput } from "@/features/workflows/workflow-step-output";
import { WorkflowStepPill } from "@/features/workflows/workflow-step-pill";

/** One block's nodes on the rail, each joined to the one above it, with a place to add a step between and after them. */
export function WorkflowBlock({ block }: { block: ColumnBlock }) {
	const { t } = useLingui();
	const { ref, prefix, items } = block;
	const owner = ref.owner;
	let endLabel: string;
	if (owner === null) endLabel = t`Add a step at the end`;
	else if (ref.branch === "then")
		endLabel = t`Add a step at the end of ${owner}'s Then`;
	else if (ref.branch === "otherwise")
		endLabel = t`Add a step at the end of ${owner}'s Otherwise`;
	else endLabel = t`Add a step at the end of ${owner}`;
	const end = { block: ref, after: items.at(-1)?.id ?? null };
	// The gaps and nodes are one keyed list, each gap keyed by its own identity rather than
	// the node below it, so an open picker keeps its search while steps come and go.
	return (
		<div className="flex w-full flex-col items-start">
			{[
				...items.flatMap((item, index) => {
					const above = items[index - 1];
					const gap = { block: ref, after: above?.id ?? null };
					return [
						<WorkflowAddGap
							key={gapKey(gap, prefix)}
							gap={gap}
							prefix={prefix}
							label={
								above === undefined
									? undefined
									: t`Add a step after ${above.id}`
							}
							isEnd={false}
						/>,
						...(item.kind === "step"
							? [
									<WorkflowStepPill key={item.id} item={item} />,
									<WorkflowStepOutput
										key={`${item.id}:output`}
										path={item.path}
									/>,
								]
							: item.kind === "call"
								? [
										<WorkflowCall key={item.id} item={item} />,
										<WorkflowStepOutput
											key={`${item.id}:output`}
											path={item.path}
										/>,
									]
								: [<WorkflowFrame key={item.id} item={item} />]),
					];
				}),
				<WorkflowAddGap
					key={gapKey(end, prefix)}
					gap={end}
					prefix={prefix}
					label={endLabel}
					isEnd
					isTabStop={items.length === 0}
				/>,
			]}
		</div>
	);
}
