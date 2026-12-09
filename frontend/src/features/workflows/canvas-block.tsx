import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { AddGap } from "@/features/workflows/add-gap";
import type { BlockRef } from "@/features/workflows/form";
import { type ColumnItem, readWireType } from "@/features/workflows/layout";
import { NodeFrame } from "@/features/workflows/node-frame";
import type { PassPlace } from "@/features/workflows/statuses";
import { StepNode } from "@/features/workflows/step-node";

const blockKey = (block: BlockRef) =>
	`${block.owner ?? "root"}:${block.branch}`;

/** One list of nodes, joined by wires that each carry a + to add a step there. */
export function CanvasBlock({
	items,
	block,
	takes,
	place,
	emptyLabel,
	after,
}: {
	items: ColumnItem[];
	block: BlockRef;
	takes: WorkflowStepValueType | undefined;
	place: PassPlace;
	emptyLabel?: string;
	// What the first node reads when it names nothing: the node before the block.
	after?: string;
}) {
	const last = items.at(-1);
	return (
		<div className="flex w-full flex-col items-start">
			{items.map((item, index) => {
				const previous = items[index - 1];
				return (
					<div key={item.id} className="flex w-full flex-col items-start">
						<AddGap
							at={
								previous === undefined
									? `start:${blockKey(block)}`
									: `after:${previous.id}`
							}
							place={{ block, index }}
							after={previous?.id ?? after}
							takes={previous?.gives ?? takes}
							wire={readWireType(item)}
							isEnd={false}
						/>
						{item.kind === "step" ? (
							<StepNode item={item} place={place} />
						) : (
							<NodeFrame item={item} place={place} />
						)}
					</div>
				);
			})}
			<AddGap
				at={
					last === undefined ? `start:${blockKey(block)}` : `after:${last.id}`
				}
				place={{ block, index: items.length }}
				after={last?.id ?? after}
				takes={last?.gives ?? takes}
				wire={last === undefined ? undefined : "neutral"}
				isEnd
				emptyLabel={items.length === 0 ? emptyLabel : undefined}
			/>
		</div>
	);
}
