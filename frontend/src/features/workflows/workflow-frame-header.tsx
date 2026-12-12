import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import { FRAME_ICONS } from "@/features/workflows/constants";
import { listFinishedWhen } from "@/features/workflows/form";
import type { ColumnFrame } from "@/features/workflows/layout";
import { readReference } from "@/features/workflows/values";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import {
	WorkflowValueChip,
	type WorkflowValueTone,
} from "@/features/workflows/workflow-value-chip";

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

function Slot({
	value,
	tone,
}: {
	value: WorkflowValue | undefined;
	tone?: WorkflowValueTone;
}) {
	if (value === undefined || value === null)
		return (
			<span
				data-slot="empty-value"
				className="inline-flex h-5.5 w-10 rounded-md border border-dashed border-border-strong"
			/>
		);
	return <WorkflowValueChip value={value} tone={tone} />;
}

/** A frame's sentence: what it tests or walks, and for a loop how it stops and what it gives. */
export function WorkflowFrameHeader({
	item,
	label,
}: {
	item: ColumnFrame;
	label: string;
}) {
	const { t } = useLingui();
	const { node } = item;
	let lead: ReactNode;
	let detail: ReactNode;
	let more: ReactNode;
	const isTrue = (condition: WorkflowValue | undefined) =>
		readReference(condition) !== undefined && <Glue>{t`is true`}</Glue>;
	if (node.kind === "loop_until") {
		const [first, ...rest] = listFinishedWhen(node);
		const condition = first?.condition ?? undefined;
		lead = (
			<>
				<Slot value={condition} tone="condition" />
				{isTrue(condition)}
			</>
		);
		detail = (
			<>
				<Glue>{t`at most`}</Glue>
				<Slot value={node.max_passes ?? undefined} />
				<Glue>
					{typeof node.max_passes === "number"
						? plural(node.max_passes, {
								one: "pass, then",
								other: "passes, then",
							})
						: t`passes, then`}
				</Glue>
				<WorkflowValueChip
					value={node.on_limit === "stop" ? t`stop` : t`carry on`}
				/>
				<Glue>{t`· gives`}</Glue>
				<Slot value={first?.value ?? undefined} />
			</>
		);
		more = rest.map((test) => (
			<span
				key={node.body.indexOf(test)}
				className="flex min-w-0 flex-wrap items-center gap-1.5 ps-8"
			>
				<Glue>{t`or`}</Glue>
				<Slot value={test.condition ?? undefined} tone="condition" />
				{isTrue(test.condition ?? undefined)}
				<Glue>{t`· gives`}</Glue>
				<Slot value={test.value ?? undefined} />
			</span>
		));
	} else if (node.kind === "for_each") {
		lead = (
			<>
				<WorkflowValueChip value={t`item`} tone="code" />
				<Glue>{t`in`}</Glue>
				<Slot value={node.items ?? undefined} />
			</>
		);
		if (node.start != null)
			detail = (
				<>
					<Glue>{t`starting from`}</Glue>
					<Slot value={node.start} />
				</>
			);
	} else {
		lead = <Slot value={node.condition ?? undefined} tone="condition" />;
	}
	return (
		<div className="flex items-start gap-3 py-2">
			<div className="grid min-w-0 flex-1 gap-1">
				<span className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5">
					<WorkflowStepIcon tone="node" icon={FRAME_ICONS[node.kind]} />
					<b className="text-sm">{label}</b>
					{lead}
				</span>
				{detail !== undefined && (
					<span className="flex min-w-0 flex-wrap items-center gap-1.5 ps-8">
						{detail}
					</span>
				)}
				{more}
			</div>
			<span className="flex h-7 shrink-0 items-center font-mono text-xs text-foreground-faint">
				{node.id}
			</span>
		</div>
	);
}
