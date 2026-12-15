import { useLingui } from "@lingui/react/macro";
import type { ColumnBlock } from "@/features/workflows/layout";
import { gapKey } from "@/features/workflows/use-workflow-picker";
import { WorkflowAddGap } from "@/features/workflows/workflow-add-gap";
import {
	WorkflowCall,
	WorkflowCallGutter,
} from "@/features/workflows/workflow-call";
import { WorkflowFrame } from "@/features/workflows/workflow-frame";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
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
						<div key={gapKey(gap, prefix)} className="flex w-full">
							<WorkflowNodeIdGutter />
							<WorkflowAddGap
								gap={gap}
								prefix={prefix}
								label={
									above === undefined
										? undefined
										: t`Add a step after ${above.id}`
								}
								isEnd={false}
							/>
						</div>,
						<div key={item.id} className="flex w-full min-w-0 items-start">
							{item.kind === "step" ? (
								<>
									<WorkflowNodeIdGutter id={item.id} className="h-8.5" />
									<WorkflowStepPill item={item} />
								</>
							) : item.kind === "call" ? (
								<>
									<WorkflowCallGutter item={item} />
									<WorkflowCall item={item} />
								</>
							) : (
								<>
									<WorkflowNodeIdGutter id={item.id} className="mt-2.25 h-7" />
									<WorkflowFrame item={item} />
								</>
							)}
						</div>,
						...(item.kind === "step" || item.kind === "call"
							? [
									<div
										key={`${item.id}:output`}
										className="flex w-full min-w-0"
									>
										<WorkflowNodeIdGutter />
										<WorkflowStepOutput path={item.path} />
									</div>,
								]
							: []),
					];
				}),
				<div key={gapKey(end, prefix)} className="flex w-full">
					<WorkflowNodeIdGutter />
					<WorkflowAddGap
						gap={end}
						prefix={prefix}
						label={endLabel}
						isEnd
						isTabStop={items.length === 0}
					/>
				</div>,
			]}
		</div>
	);
}
