import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import { FRAME_ICONS } from "@/features/workflows/constants";
import {
	addFinishedWhen,
	countSteps,
	listFinishedWhen,
	setFinishedWhen,
	setFrameField,
} from "@/features/workflows/form";
import type { ColumnFrame } from "@/features/workflows/layout";
import {
	findFinishedWhenScopes,
	findScope,
	readsGone,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { readReference } from "@/features/workflows/values";
import { WorkflowConditionControl } from "@/features/workflows/workflow-condition-control";
import { WorkflowNodeToolbar } from "@/features/workflows/workflow-node-toolbar";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import {
	WorkflowValueChip,
	type WorkflowValueTone,
} from "@/features/workflows/workflow-value-chip";
import { cn } from "@/lib/utils";
import { ChevronRightIcon } from "@/ui/icons";

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

function Slot({
	value,
	tone,
	isGone = false,
}: {
	value: WorkflowValue | undefined;
	tone?: WorkflowValueTone;
	isGone?: boolean;
}) {
	if (value === undefined)
		return (
			<span
				data-slot="empty-value"
				className="inline-flex h-5.5 w-10 rounded-md border border-dashed border-border-strong"
			/>
		);
	return <WorkflowValueChip value={value} tone={tone} isGone={isGone} />;
}

/** A frame's sentence: what it tests or walks, and for a loop how it stops and what it gives. */
export function WorkflowFrameHeader({
	item,
	label,
	isSelected,
	isFolded,
	onFold,
	handleRef,
}: {
	item: ColumnFrame;
	label: string;
	isSelected: boolean;
	isFolded: boolean;
	onFold: () => void;
	handleRef?: (element: Element | null) => void;
}) {
	const { t } = useLingui();
	const { node } = item;
	const { form, edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const variables = form?.variables ?? [];
	const scope = (form && findScope(form, steps, node.id)) ?? { outputs: [] };
	const isGone = (value: unknown) => readsGone(value, scope, variables);
	let lead: ReactNode;
	let detail: ReactNode;
	let more: ReactNode;
	const isTrue = (condition: WorkflowValue | undefined) =>
		readReference(condition) !== undefined && <Glue>{t`is true`}</Glue>;
	if (node.kind === "loop_until") {
		const [first, ...rest] = listFinishedWhen(node);
		const testScopes =
			form === null ? [] : findFinishedWhenScopes(form, steps, node.id);
		const isGoneInTest = (value: unknown, index: number) =>
			readsGone(value, testScopes[index] ?? scope, variables, true);
		const condition = first?.condition ?? undefined;
		const testScope = (index: number) =>
			testScopes[index] ??
			(form === null
				? scope
				: (findFinishedWhenScopes(
						addFinishedWhen(form, node.id),
						steps,
						node.id,
					).at(-1) ?? scope));
		const testLabel = (index: number) => {
			const n = index + 1;
			return index === 0 ? t`Test of ${node.id}` : t`Test ${n} of ${node.id}`;
		};
		const conditionOf = (index: number, value: WorkflowValue | undefined) =>
			form === null ? (
				<>
					<Slot
						value={value}
						tone="condition"
						isGone={isGoneInTest(value, index)}
					/>
					{isTrue(value)}
				</>
			) : (
				<WorkflowConditionControl
					value={value}
					scope={testScope(index)}
					label={testLabel(index)}
					isLoopTest
					variant="chip"
					onChange={(next) =>
						edit(
							(current) =>
								setFinishedWhen(current, node.id, index, { condition: next }),
							`${node.id}:test:${index}:condition`,
						)
					}
				/>
			);
		lead = conditionOf(0, condition);
		detail = (
			<>
				<Glue>{t`at most`}</Glue>
				<Slot
					value={node.max_passes ?? undefined}
					isGone={isGone(node.max_passes)}
				/>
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
				<Slot value={first?.value} isGone={isGoneInTest(first?.value, 0)} />
			</>
		);
		more = rest.map((test, index) => (
			<span
				key={node.body.indexOf(test)}
				className="flex min-w-0 flex-wrap items-center gap-1.5 ps-14"
			>
				<Glue>{t`or`}</Glue>
				{conditionOf(index + 1, test.condition ?? undefined)}
				<Glue>{t`· gives`}</Glue>
				<Slot value={test.value} isGone={isGoneInTest(test.value, index + 1)} />
			</span>
		));
	} else if (node.kind === "for_each") {
		lead = (
			<>
				<WorkflowValueChip value={t`item`} tone="code" />
				<Glue>{t`in`}</Glue>
				<Slot value={node.items ?? undefined} isGone={isGone(node.items)} />
			</>
		);
		if (node.start != null)
			detail = (
				<>
					<Glue>{t`starting from`}</Glue>
					<Slot value={node.start} isGone={isGone(node.start)} />
				</>
			);
	} else {
		lead =
			form === null ? (
				<Slot
					value={node.condition ?? undefined}
					tone="condition"
					isGone={isGone(node.condition)}
				/>
			) : (
				<WorkflowConditionControl
					value={node.condition}
					scope={scope}
					label={t`Condition of ${node.id}`}
					isLoopTest={false}
					variant="chip"
					onChange={(next) =>
						edit(
							(current) => setFrameField(current, node.id, "condition", next),
							`${node.id}:condition`,
						)
					}
				/>
			);
	}
	return (
		<div ref={handleRef} className="group/header flex items-start gap-3 py-2">
			<div className="grid min-w-0 flex-1 gap-1">
				<span className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5">
					<button
						type="button"
						aria-label={isFolded ? t`Unfold ${node.id}` : t`Fold ${node.id}`}
						onClick={onFold}
						className="grid size-5 cursor-pointer place-items-center rounded-md text-foreground-faint outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-soft"
					>
						<ChevronRightIcon
							className={cn(
								"size-3.5 transition-transform motion-reduce:transition-none",
								!isFolded && "rotate-90",
							)}
						/>
					</button>
					<WorkflowStepIcon tone="node" icon={FRAME_ICONS[node.kind]} />
					<b className="text-sm">{label}</b>
					{lead}
				</span>
				{!isFolded && detail !== undefined && (
					<span className="flex min-w-0 flex-wrap items-center gap-1.5 ps-14">
						{detail}
					</span>
				)}
				{!isFolded && more}
			</div>
			{isFolded ? (
				<span className="flex h-7 shrink-0 items-center text-sm text-foreground-secondary">
					{plural(countSteps(node), { one: "# step", other: "# steps" })}
				</span>
			) : (
				<span className="flex h-7 shrink-0 items-center font-mono text-xs text-foreground-faint">
					{node.id}
				</span>
			)}
			<WorkflowNodeToolbar
				id={node.id}
				className={cn(
					"invisible -my-0.5 group-hover/header:visible group-focus-visible/frame:visible focus-within:visible has-data-popup-open:visible",
					isSelected && "visible",
				)}
			/>
		</div>
	);
}
